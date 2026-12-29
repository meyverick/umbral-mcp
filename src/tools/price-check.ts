import { z } from "zod";

import { plainPrice, roundHalfUpDiv } from "../analysis/engine.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import {
  analysisMeta,
  basisFields,
  buildAnalysisSnapshots,
  parsePriceBasisArg,
  parseRequestedItems,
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
          item: { type: ["string", "number"], description: "Item id or exact item name" },
          quantity: { type: "integer", minimum: 1, description: "Units priced (default 1)" },
        },
        required: ["item"],
      },
      description: "Items to price in one house (required)",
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
      description: "House price basis (default market)",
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
      description: "Priced rows per page (default 20)",
    },
    offset: { type: "integer", minimum: 0 },
  },
  required: ["items"],
};

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const priceBasis = parsePriceBasisArg(args.price_basis);
  const snapshots = await buildAnalysisSnapshots(
    deps,
    { region: args.region, realm: args.realm, faction: args.faction },
    { priceBasis, intermediates: "none", overridesRaw: args.price_overrides, needsRecipes: false },
  );
  const requested = parseRequestedItems(args.items, snapshots.itemsView.items.rows);

  const priced: Array<Record<string, unknown>> = [];
  const unpriced: Array<Record<string, unknown>> = [];
  let knownTotal = 0;
  for (const { itemId, quantity } of requested) {
    const name = snapshots.nameById.get(itemId) ?? null;
    const override = snapshots.ctx.overrides.get(itemId);
    if (override !== undefined) {
      const total = override * quantity;
      knownTotal += total;
      priced.push({
        id: itemId,
        url: itemUrl(itemId),
        name,
        quantity,
        source: "override",
        ...moneyPair("unit_price", override),
        ...moneyPair("total", total),
      });
      continue;
    }
    const plain = plainPrice(snapshots.ctx, itemId);
    const housePrice = plain.row && plain.price !== null ? plain.price : null;
    const vendor = snapshots.ctx.vendorById.get(itemId);
    const vendorTotal = vendor
      ? roundHalfUpDiv(vendor.purchasePriceCopper * quantity, vendor.bundleSize)
      : null;
    if (
      vendor &&
      vendorTotal !== null &&
      (housePrice === null || vendorTotal < housePrice * quantity)
    ) {
      knownTotal += vendorTotal;
      priced.push({
        id: itemId,
        url: itemUrl(itemId),
        name,
        quantity,
        source: "vendor",
        ...moneyPair("unit_price", vendor.purchasePriceCopper / vendor.bundleSize),
        ...moneyPair("total", vendorTotal),
        ...moneyPair("bundle_price", vendor.purchasePriceCopper),
        bundle_size: vendor.bundleSize,
        buy_quantity: Math.ceil(quantity / vendor.bundleSize) * vendor.bundleSize,
        ...moneyPair(
          "checkout_cost",
          Math.ceil(quantity / vendor.bundleSize) * vendor.purchasePriceCopper,
        ),
        estimated_prorated:
          quantity % vendor.bundleSize !== 0 ||
          vendor.purchasePriceCopper % vendor.bundleSize !== 0,
        ...(housePrice !== null && plain.row
          ? {
              ...moneyPair("house_unit_price", housePrice),
              listed_quantity: plain.row.quantity,
            }
          : {}),
      });
      continue;
    }
    if (housePrice === null || !plain.row) {
      unpriced.push({ id: itemId, url: itemUrl(itemId), name, quantity });
      continue;
    }
    const total = housePrice * quantity;
    knownTotal += total;
    const warnings: string[] = [];
    if (quantity > plain.row.quantity) warnings.push("quantity_exceeds_listed");
    priced.push({
      id: itemId,
      url: itemUrl(itemId),
      name,
      quantity,
      source: "buy",
      ...moneyPair("unit_price", housePrice),
      ...moneyPair("total", total),
      listed_quantity: plain.row.quantity,
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  }

  const hasVendorRows = priced.some((row) => row.source === "vendor");
  return buildPagedResult(priced, {
    limit: args.limit,
    offset: args.offset,
    make: (pageRows, page) => ({
      ...analysisMeta(deps, snapshots),
      ...basisFields(snapshots.market, priceBasis),
      rows: pageRows,
      unpriced,
      ...moneyPair("known_total", knownTotal),
      known_count: priced.length,
      unpriced_count: unpriced.length,
      page,
      ...(hasVendorRows
        ? { notes: ["Vendor prices are base prices; reputation discounts are not applied."] }
        : {}),
    }),
  });
}

export const priceCheckTool: ToolDef<typeof schema> = {
  name: "umbral_price_check",
  description:
    "Price a list of items with quantities in one house: each item's unit price and total at the cheaper of vendor and house price (vendor lines show the house price too when one exists; a vendor item with no listing is still priced), the sum of the known totals, and unpriced items listed separately. Plain row only — suffix-only items have no single house price. Arguments: items ([{item, quantity}], required), region/realm/faction (market), price_basis (market|lowest|median), price_overrides, limit/offset (priced rows).",
  schema,
  jsonSchema,
  handler,
};
