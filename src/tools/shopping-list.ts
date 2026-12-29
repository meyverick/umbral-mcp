import { z } from "zod";

import { planCrafts } from "../analysis/planner.ts";
import { UmbralError } from "../errors.ts";
import { itemUrl, normalizeLimit, normalizeOffset } from "../format.ts";
import {
  analysisMeta,
  basisFields,
  boughtTotalsByItem,
  buildAnalysisSnapshots,
  cooldownFields,
  fitUniformSections,
  parseIntermediatesArg,
  parsePriceBasisArg,
  parseRequestedItems,
  wireCostLine,
  wireRecipeRef,
} from "./analysis-shared.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { moneyPair, parseToolArgs, type ToolDeps } from "./shared.ts";

const schema = z.object({
  items: z
    .array(z.object({ item: z.union([z.number(), z.string()]), quantity: z.number().optional() }))
    .optional(),
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
  price_basis: z.string().optional(),
  intermediates: z.string().optional(),
  price_overrides: z
    .array(z.object({ item: z.union([z.number(), z.string()]), price: z.number() }))
    .optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    items: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: {
        type: "object",
        properties: {
          item: { type: ["string", "number"], description: "Product item id or exact item name" },
          quantity: { type: "integer", minimum: 1, description: "Units wanted (default 1)" },
        },
        required: ["item"],
      },
      description: "One or more products to craft, with quantities (required)",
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
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description:
        "Rows per section per page (products, intermediate_crafts, materials; default 20)",
    },
    offset: { type: "integer", minimum: 0 },
  },
  required: ["items"],
};

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const priceBasis = parsePriceBasisArg(args.price_basis);
  const intermediates = parseIntermediatesArg(args.intermediates);
  const snapshots = await buildAnalysisSnapshots(
    deps,
    { region: args.region, realm: args.realm, faction: args.faction },
    { priceBasis, intermediates, overridesRaw: args.price_overrides },
  );
  const requested = parseRequestedItems(args.items, snapshots.itemsView.items.rows);
  const plan = planCrafts(snapshots.ctx, { requests: requested });
  if (plan.missingTopItemId !== undefined) {
    const missing = plan.missingTopItemId;
    throw new UmbralError(
      "not_found",
      `No recipe makes item ${missing} (${snapshots.nameById.get(missing) ?? "unknown name"}), so it cannot be expanded into a shopping list.`,
      { hint: "Use umbral_recipes to find recipes by product, material or profession." },
    );
  }

  const requestedIds = new Set(requested.map((entry) => entry.itemId));
  const products = requested.map(({ itemId, quantity }) => {
    const top = plan.topByItem.get(itemId) as NonNullable<ReturnType<typeof plan.topByItem.get>>;
    const mergedCrafts = plan.crafts
      .filter((craft) => craft.itemId === itemId && craft.recipe.spell === top.recipe.spell)
      .reduce((sum, craft) => sum + craft.crafts, 0);
    const craftsTotal = mergedCrafts > 0 ? mergedCrafts : top.crafts;
    return {
      id: itemId,
      url: itemUrl(itemId),
      name: snapshots.nameById.get(itemId) ?? null,
      quantity,
      crafts: craftsTotal,
      produced_quantity: craftsTotal * (top.recipe.quantity as number),
      leftover_quantity: plan.leftoverByItem.get(itemId) ?? top.leftoverQuantity,
      recipe: wireRecipeRef(top.recipe),
      ...cooldownFields(itemId, top.recipe.spell),
    };
  });
  const intermediateCrafts = plan.crafts
    .filter(
      (craft) =>
        !(
          requestedIds.has(craft.itemId) &&
          plan.topByItem.get(craft.itemId)?.recipe.spell === craft.recipe.spell
        ),
    )
    .map((craft) => ({
      id: craft.itemId,
      url: itemUrl(craft.itemId),
      name: snapshots.nameById.get(craft.itemId) ?? null,
      crafts: craft.crafts,
      produced_quantity: craft.producedQuantity,
      leftover_quantity: craft.leftoverQuantity,
      recipe: wireRecipeRef(craft.recipe),
      ...cooldownFields(craft.itemId, craft.recipe.spell),
    }));

  const notes: string[] = [];
  if (!plan.complete) {
    notes.push("Total is incomplete: unknown materials are never counted as zero.");
  }
  if (plan.leaves.some((leaf) => leaf.source === "vendor")) {
    notes.push("Vendor prices are base prices; reputation discounts are not applied.");
  }
  const boughtTotals = boughtTotalsByItem(plan.leaves);
  const rows = plan.leaves.map((line) =>
    wireCostLine(line, snapshots.nameById, snapshots.ctx.recipesByProduct, boughtTotals),
  );
  // Uniform section paging (like trends): products,
  // intermediate_crafts and materials share one offset/next_offset,
  // so a 200-product list pages instead of failing the payload cap
  // on metadata alone. Totals always cover the whole list.
  const limit = normalizeLimit(args.limit);
  const offset = normalizeOffset(args.offset);
  return fitUniformSections(
    [products, intermediateCrafts, rows],
    offset,
    limit,
    (pages, infos) => ({
      ...analysisMeta(deps, snapshots),
      ...basisFields(snapshots.market, priceBasis),
      products: pages[0],
      intermediate_crafts: pages[1],
      materials: pages[2],
      products_page: infos[0],
      intermediate_crafts_page: infos[1],
      materials_page: infos[2],
      page: infos[2],
      next_offset: infos[0]?.next_offset ?? null,
      truncated: infos.some((info) => info.truncated),
      complete: plan.complete,
      ...moneyPair("total_cost", plan.totalCopper),
      ...moneyPair("total_checkout_cost", plan.totalCheckoutCopper),
      ...(notes.length > 0 ? { notes } : {}),
    }),
  );
}

export const shoppingListTool: ToolDef<typeof schema> = {
  name: "umbral_shopping_list",
  description:
    "Expand one or more products (with quantities) into the combined materials to obtain: whole crafts per product (rounding up yields; requested units and part demand for the same item merge into one craft count), intermediate crafts to perform (intermediate_crafts, with crafts/produced/leftover/recipe/cooldown), shared materials summed once, each material's cheapest source and cost (total null with complete:false when anything is unknown). Arguments: items ([{item, quantity}], required), region/realm/faction (market), price_basis, intermediates (same|none|any), price_overrides, limit/offset (per section: products, intermediate_crafts, materials share one offset/next_offset).",
  schema,
  jsonSchema,
  handler,
};
