import { z } from "zod";

import { planCrafts } from "../analysis/planner.ts";
import { UmbralError } from "../errors.ts";
import { itemUrl } from "../format.ts";
import {
  analysisMeta,
  basisFields,
  boughtTotalsByItem,
  buildAnalysisSnapshots,
  cooldownFields,
  parseIntermediatesArg,
  parsePriceBasisArg,
  resolveHouseItemId,
  wireCostLine,
  wireRecipeRef,
} from "./analysis-shared.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { intArg, moneyPair, parseToolArgs, type ToolDeps } from "./shared.ts";

const schema = z.object({
  item: z.union([z.number(), z.string()]).optional(),
  quantity: z.number().optional(),
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
  price_basis: z.string().optional(),
  intermediates: z.string().optional(),
  price_overrides: z
    .array(z.object({ item: z.union([z.number(), z.string()]), price: z.number() }))
    .optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    item: {
      type: ["string", "number"],
      description: "Product item id or exact item name (required)",
    },
    quantity: {
      type: "integer",
      minimum: 1,
      description: "Units to craft (default 1); crafts round up to whole yields",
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
      description: "House price basis for buying (default market)",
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
  },
  required: ["item"],
};

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const priceBasis = parsePriceBasisArg(args.price_basis);
  const intermediates = parseIntermediatesArg(args.intermediates);
  const quantity = intArg(args.quantity, "quantity", { min: 1 }) ?? 1;
  const snapshots = await buildAnalysisSnapshots(
    deps,
    { region: args.region, realm: args.realm, faction: args.faction },
    { priceBasis, intermediates, overridesRaw: args.price_overrides },
  );
  const rows = snapshots.itemsView.items.rows;
  const itemId = resolveHouseItemId(args.item, rows);
  const plan = planCrafts(snapshots.ctx, {
    requests: [{ itemId, quantity }],
    buildTreeForItemId: itemId,
  });
  if (plan.missingTopItemId !== undefined) {
    throw new UmbralError(
      "not_found",
      `No recipe makes item ${itemId} (${snapshots.nameById.get(itemId) ?? "unknown name"}).`,
      {
        hint: "Use umbral_recipes to find recipes by product, material or profession.",
      },
    );
  }
  const notes: string[] = [];
  if (!plan.complete) {
    notes.push("Total is incomplete: unknown materials are never counted as zero.");
  }
  if (plan.leaves.some((leaf) => leaf.source === "vendor")) {
    notes.push("Vendor prices are base prices; reputation discounts are not applied.");
  }
  const tree = plan.tree as NonNullable<typeof plan.tree>;
  const topRecipe = plan.topByItem.get(itemId)?.recipe as NonNullable<
    ReturnType<typeof plan.topByItem.get>
  >["recipe"];
  return {
    ...analysisMeta(deps, snapshots),
    ...basisFields(snapshots.market, priceBasis),
    item: {
      id: itemId,
      name: snapshots.nameById.get(itemId) ?? null,
      url: itemUrl(itemId),
      // Item-level mark only when EVERY recipe making this item has
      // a cooldown; the chosen recipe's own mark follows below.
      ...cooldownFields(itemId, undefined, snapshots.ctx.recipesByProduct.get(itemId) ?? []),
    },
    quantity,
    crafts: tree.crafts,
    produced_quantity: tree.producedQuantity,
    leftover_quantity: tree.leftoverQuantity,
    recipe: wireRecipeRef(topRecipe),
    ...cooldownFields(itemId, topRecipe.spell),
    materials: (tree.materials ?? []).map((line) =>
      wireCostLine(
        line,
        snapshots.nameById,
        snapshots.ctx.recipesByProduct,
        boughtTotalsByItem([tree]),
      ),
    ),
    complete: plan.complete,
    ...moneyPair("total_cost", plan.totalCopper),
    ...moneyPair("total_checkout_cost", plan.totalCheckoutCopper),
    ...(notes.length > 0 ? { notes } : {}),
  };
}

export const craftCostTool: ToolDef<typeof schema> = {
  name: "umbral_craft_cost",
  description:
    "Break down crafting a product: whole crafts needed, each material's cheapest source (override, vendor, buy or craft), nested material costs, and the total (null with complete:false when any material is unknown — never zero). A part shared between branches is costed once at its first branch and shown at zero cost (shared:true) afterwards, so line costs sum to the total. Arguments: item (id or exact name, required), quantity (units, default 1), region/realm/faction (market), price_basis (market|lowest|median), intermediates (same|none|any), price_overrides ([{item, price}] copper).",
  schema,
  jsonSchema,
  handler,
};
