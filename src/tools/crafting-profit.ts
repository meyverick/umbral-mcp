import { z } from "zod";

import { plainPrice } from "../analysis/engine.ts";
import { saleProceedsCopper } from "../analysis/fees.ts";
import { planCrafts } from "../analysis/planner.ts";
import { listedDaysInWindow, thinSkipRule } from "../analysis/thin.ts";
import { cooldownForSpell } from "../data/cooldowns.ts";
import { UmbralError } from "../errors.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import type { Recipe } from "../types.ts";
import {
  analysisMeta,
  basisFields,
  buildAnalysisSnapshots,
  cooldownFields,
  parseIntermediatesArg,
  parseMinListedDaysArg,
  parseMinSoldPerDayArg,
  parsePriceBasisArg,
  parseProfessionArg,
  signedMoneyPair,
} from "./analysis-shared.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { intArg, optStringArg, parseToolArgs, type ToolDeps } from "./shared.ts";

const schema = z.object({
  profession: z.string().optional(),
  min_profit: z.number().optional(),
  max_material_cost: z.number().optional(),
  cooldown: z.string().optional(),
  rank_by: z.string().optional(),
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
  price_basis: z.string().optional(),
  intermediates: z.string().optional(),
  price_overrides: z
    .array(z.object({ item: z.union([z.number(), z.string()]), price: z.number() }))
    .optional(),
  min_sold_per_day: z.number().optional(),
  min_listed_days: z.number().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    profession: {
      type: "string",
      enum: [
        "alchemy",
        "blacksmithing",
        "cooking",
        "enchanting",
        "engineering",
        "first-aid",
        "fishing",
        "herbalism",
        "leatherworking",
        "mining",
        "skinning",
        "tailoring",
      ],
    },
    min_profit: {
      type: "integer",
      description: "Only recipes with at least this profit in copper (may be negative)",
    },
    max_material_cost: {
      type: "integer",
      minimum: 0,
      description: "Only recipes whose material cost is at most this many copper",
    },
    cooldown: {
      type: "string",
      enum: ["any", "only", "none"],
      description:
        "Cooldown scope: any (default), only cooldown recipes, or none (exclude cooldown recipes)",
    },
    rank_by: {
      type: "string",
      enum: ["profit", "margin", "daily_potential"],
      description:
        "Ranking: per-craft profit (default), per-craft margin percent, or daily potential = per-unit profit x sales per day",
    },
    region: { type: "string", enum: ["eu", "us"] },
    realm: { type: "string", enum: ["normal", "pve", "pvp", "rp", "rppvp"] },
    faction: {
      type: "string",
      enum: ["alliance", "horde", "neutral"],
      description: "neutral = Blackwater (15% auction cut; faction houses 5%)",
    },
    price_basis: {
      type: "string",
      enum: ["market", "lowest", "median"],
      description: "House price basis for buying and selling (default market)",
    },
    intermediates: {
      type: "string",
      enum: ["same", "none", "any"],
      description:
        "Craft intermediates only in the recipe's profession (same, default), never (none), or any profession (any)",
    },
    price_overrides: {
      type: "array",
      items: {
        type: "object",
        properties: {
          item: { type: ["string", "number"], description: "Item id or exact item name" },
          price: {
            type: "integer",
            minimum: 0,
            description: "Caller-supplied unit price in copper",
          },
        },
        required: ["item", "price"],
      },
      description:
        "Per-item unit prices in copper supplied by the caller; an override price wins for that item",
    },
    min_sold_per_day: {
      type: "number",
      minimum: 0,
      description:
        "Thin-market rule: skip products selling less than this per day (default 1; 0 also admits unknown sales figures)",
    },
    min_listed_days: {
      type: "integer",
      minimum: 0,
      maximum: 14,
      description:
        "Thin-market rule: skip products listed on fewer than this many of the last 14 days (default 7)",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Ranked rows per page (default 20)",
    },
    offset: { type: "integer", minimum: 0 },
  },
};

type RankBy = "profit" | "margin" | "daily_potential";
const RANK_BYS = ["profit", "margin", "daily_potential"] as const;

function parseRankByArg(value: unknown): RankBy {
  const raw = optStringArg(value, "rank_by");
  if (raw === undefined) return "profit";
  const rankBy = raw.trim().toLowerCase();
  if (!(RANK_BYS as readonly string[]).includes(rankBy)) {
    throw new UmbralError(
      "validation",
      `rank_by must be one of ${RANK_BYS.join(", ")}; got ${JSON.stringify(raw)}.`,
    );
  }
  return rankBy as RankBy;
}

type CooldownMode = "any" | "only" | "none";

function parseCooldownArg(value: unknown): CooldownMode {
  const raw = optStringArg(value, "cooldown");
  if (raw === undefined) return "any";
  const mode = raw.trim().toLowerCase();
  if (mode !== "any" && mode !== "only" && mode !== "none") {
    throw new UmbralError(
      "validation",
      `cooldown must be one of any, only, none; got ${JSON.stringify(raw)}.`,
    );
  }
  return mode as CooldownMode;
}

function recipeCooldown(recipe: Recipe): ReturnType<typeof cooldownForSpell> {
  // Per-recipe: a non-cooldown recipe for a cooldown product (e.g.
  // Smelt Gold beside Transmute: Iron to Gold) is not a cooldown craft.
  return cooldownForSpell(recipe.spell);
}

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const profession = parseProfessionArg(args.profession);
  const priceBasis = parsePriceBasisArg(args.price_basis);
  const intermediates = parseIntermediatesArg(args.intermediates);
  const cooldownMode = parseCooldownArg(args.cooldown);
  const rankBy = parseRankByArg(args.rank_by);
  const minProfit = intArg(args.min_profit, "min_profit");
  const maxMaterialCost = intArg(args.max_material_cost, "max_material_cost", { min: 0 });
  const minSoldPerDay = parseMinSoldPerDayArg(args.min_sold_per_day);
  const minListedDays = parseMinListedDaysArg(args.min_listed_days);

  const snapshots = await buildAnalysisSnapshots(
    deps,
    { region: args.region, realm: args.realm, faction: args.faction },
    { priceBasis, intermediates, overridesRaw: args.price_overrides, needsHistory: true },
  );
  const history = snapshots.historyView?.history;
  const recipes = snapshots.recipesView?.recipes.recipes ?? [];

  const excluded = {
    no_item_product: 0,
    missing_product_price: 0,
    missing_material_price: 0,
    filtered_out: 0,
    thin_sold_per_day: 0,
    thin_unknown_sales: 0,
    thin_listed_days: 0,
  };

  let sawVendorInRankedCost = false;

  interface RankedRow {
    wire: Record<string, unknown>;
    profit: number;
    marginPercent: number | null;
    dailyPotential: number | null;
    productId: number;
    profession: string;
    spell: number;
  }
  const ranked: RankedRow[] = [];

  for (const recipe of recipes) {
    if (profession !== undefined && recipe.profession !== profession) continue;
    const cooldown = recipeCooldown(recipe);
    if (cooldownMode === "only" && !cooldown) continue;
    if (cooldownMode === "none" && cooldown) continue;

    if (recipe.productId === null) {
      // Enchants and similar make no saleable item; they are not
      // "missing a price", so they are counted separately.
      excluded.no_item_product += 1;
      continue;
    }
    const yieldQuantity = recipe.quantity;
    if (yieldQuantity === null) {
      excluded.missing_product_price += 1;
      continue;
    }
    const productId = recipe.productId;
    const overridePrice = snapshots.ctx.overrides.get(productId);
    const plain = plainPrice(snapshots.ctx, productId);
    const productPrice = overridePrice ?? plain.price;
    if (productPrice === null) {
      excluded.missing_product_price += 1;
      continue;
    }

    const plan = planCrafts(snapshots.ctx, {
      demands: recipe.reagents.map(([itemId, quantity]) => ({
        itemId,
        quantity,
        consumerProfession: recipe.profession,
      })),
    });
    if (!plan.complete || plan.totalCopper === null) {
      excluded.missing_material_price += 1;
      continue;
    }
    const materialCost = plan.totalCopper;
    // Per craft: the whole yield is sold, so proceeds are the after-cut
    // value of price x yield. product_price stays the unit price.
    const proceeds = saleProceedsCopper(productPrice * yieldQuantity, snapshots.market.faction);
    const profit = proceeds - materialCost;
    if (
      (minProfit !== undefined && profit < minProfit) ||
      (maxMaterialCost !== undefined && materialCost > maxMaterialCost)
    ) {
      excluded.filtered_out += 1;
      continue;
    }

    const soldPerDay = plain.row?.soldPerDay ?? null;
    const listedDays = listedDaysInWindow(history, productId);
    const thinRule = thinSkipRule(soldPerDay, listedDays, { minSoldPerDay, minListedDays });
    if (thinRule === "sold_per_day") {
      excluded.thin_sold_per_day += 1;
      continue;
    }
    if (thinRule === "unknown_sales") {
      excluded.thin_unknown_sales += 1;
      continue;
    }
    if (thinRule === "listed_days") {
      excluded.thin_listed_days += 1;
      continue;
    }

    const marginPercent = proceeds > 0 ? Math.round((profit / proceeds) * 100 * 100) / 100 : null;
    // Per-unit profit x units sold per day = per-craft profit x sales/day / yield.
    const dailyPotential =
      soldPerDay === null || soldPerDay === undefined
        ? null
        : Math.round((profit * soldPerDay) / yieldQuantity);
    if (plan.leaves.some((leaf) => leaf.source === "vendor")) sawVendorInRankedCost = true;
    ranked.push({
      profit,
      marginPercent,
      dailyPotential,
      productId,
      profession: recipe.profession,
      spell: recipe.spell,
      wire: {
        recipe_id: recipe.recipeId,
        spell: recipe.spell,
        name: recipe.name,
        profession: recipe.profession,
        product: {
          id: productId,
          url: itemUrl(productId),
          name: snapshots.nameById.get(productId) ?? null,
        },
        product_quantity: recipe.quantity,
        ...signedMoneyPair("product_price", productPrice),
        ...signedMoneyPair("proceeds", proceeds),
        ...signedMoneyPair("material_cost", materialCost),
        ...signedMoneyPair("profit", profit),
        margin_percent: marginPercent,
        ...signedMoneyPair("daily_potential", dailyPotential),
        sales_per_day: soldPerDay ?? null,
        listed_days_last_14: listedDays,
        ...cooldownFields(productId, recipe.spell),
      },
    });
  }

  ranked.sort((a, b) => {
    let primary = 0;
    if (rankBy === "profit") primary = b.profit - a.profit;
    else if (rankBy === "margin") {
      if (a.marginPercent === null && b.marginPercent === null) primary = 0;
      else if (a.marginPercent === null) primary = 1;
      else if (b.marginPercent === null) primary = -1;
      else primary = b.marginPercent - a.marginPercent;
    } else {
      if (a.dailyPotential === null && b.dailyPotential === null) primary = 0;
      else if (a.dailyPotential === null) primary = 1;
      else if (b.dailyPotential === null) primary = -1;
      else primary = b.dailyPotential - a.dailyPotential;
    }
    if (primary !== 0) return primary;
    const byProfit = b.profit - a.profit;
    if (byProfit !== 0) return byProfit;
    if (a.productId !== b.productId) return a.productId - b.productId;
    if (a.profession !== b.profession) return a.profession < b.profession ? -1 : 1;
    return a.spell - b.spell;
  });

  const notes = [
    "Sales per day figures are region-wide estimates.",
    "daily_potential ignores cooldowns: a cooldown craft can be made far less often than it sells.",
  ];
  if (sawVendorInRankedCost) {
    notes.push("Vendor prices are base prices; reputation discounts are not applied.");
  }
  const rows = ranked.map((row) => row.wire);
  return buildPagedResult(rows, {
    limit: args.limit,
    offset: args.offset,
    make: (pageRows, page) => ({
      ...analysisMeta(deps, snapshots),
      ...basisFields(snapshots.market, priceBasis),
      profession: profession ?? null,
      rank_by: rankBy,
      min_sold_per_day: minSoldPerDay,
      min_listed_days: minListedDays,
      excluded,
      notes,
      rows: pageRows,
      page,
    }),
  });
}

export const craftingProfitTool: ToolDef<typeof schema> = {
  name: "umbral_crafting_profit",
  description:
    "Rank recipes by profit, margin or daily potential in one house, after the auction cut. All money figures are PER CRAFT (one craft yields product_quantity units; proceeds are for the whole yield), while product_price is the unit price. Margin = profit / after-cut proceeds. Daily potential = per-unit profit x sales per day (it ignores cooldowns, so a cooldown craft can be made far less often than it sells). Rows show proceeds, material cost (cheapest source per material), profit, margin, sales per day and cooldowns, best first. Only recipes with a product price and all materials priced are ranked; recipes that make no item are counted separately as no_item_product. Thin markets are skipped by default (min 1 sale/day and 7 listed days of the last 14, adjustable) with per-rule skip counts. Arguments: region/realm/faction (market), profession, min_profit/max_material_cost (copper, per craft), cooldown (any|only|none), rank_by, price_basis, intermediates, price_overrides, min_sold_per_day/min_listed_days, limit/offset.",
  schema,
  jsonSchema,
  handler,
};
