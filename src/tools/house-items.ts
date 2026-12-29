import { z } from "zod";

import { UmbralError } from "../errors.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import type { HouseItemRow } from "../types.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import {
  intArg,
  marketSummaryOf,
  metaFor,
  moneyPair,
  optStringArg,
  parseToolArgs,
  resolveMarketArg,
  type ToolDeps,
} from "./shared.ts";

const schema = z.object({
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
  query: z.string().optional(),
  quality: z.number().optional(),
  item_class: z.number().optional(),
  min_item_level: z.number().optional(),
  max_item_level: z.number().optional(),
  min_price: z.number().optional(),
  max_price: z.number().optional(),
  min_quantity: z.number().optional(),
  sort: z.string().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    region: { type: "string", enum: ["eu", "us"] },
    realm: { type: "string", enum: ["normal", "pve", "pvp", "rp", "rppvp"] },
    faction: {
      type: "string",
      enum: ["alliance", "horde", "neutral"],
      description: "neutral = Blackwater",
    },
    query: { type: "string", description: "Item name text (case-insensitive substring)" },
    quality: { type: "integer", minimum: 0, maximum: 7 },
    item_class: { type: "integer", minimum: 0 },
    min_item_level: { type: "integer", minimum: 0 },
    max_item_level: { type: "integer", minimum: 0 },
    min_price: { type: "integer", minimum: 0, description: "Copper, on the lowest buyout" },
    max_price: { type: "integer", minimum: 0, description: "Copper, on the lowest buyout" },
    min_quantity: { type: "integer", minimum: 0 },
    sort: {
      type: "string",
      description:
        "id|name|quality|item_level|min_price|market_value|median|quantity|auctions, '-' prefix = descending",
    },
    limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 20" },
    offset: { type: "integer", minimum: 0 },
  },
};

const SORT_KEYS = [
  "id",
  "name",
  "quality",
  "item_level",
  "min_price",
  "market_value",
  "median",
  "quantity",
  "auctions",
] as const;
type SortKey = (typeof SORT_KEYS)[number];

function compareText(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortValue(row: HouseItemRow, key: SortKey): string | number | null {
  switch (key) {
    case "id":
      return row.id;
    case "name":
      return row.name;
    case "quality":
      return row.quality;
    case "item_level":
      return row.itemLevel;
    case "min_price":
      return row.minPriceCopper;
    case "market_value":
      return row.marketValueCopper;
    case "median":
      return row.medianCopper;
    case "quantity":
      return row.quantity;
    case "auctions":
      return row.auctions;
  }
}

/**
 * Deterministic ordering: the requested key (a leading "-" reverses
 * it), null prices always last, then id/bkey/sfx tie-breaks so every
 * page walk covers each matching row exactly once.
 */
function compareRows(a: HouseItemRow, b: HouseItemRow, key: SortKey, descending: boolean): number {
  const aValue = sortValue(a, key);
  const bValue = sortValue(b, key);
  if (aValue === null && bValue !== null) return 1;
  if (aValue !== null && bValue === null) return -1;
  if (aValue !== null && bValue !== null) {
    const primary =
      typeof aValue === "string" && typeof bValue === "string"
        ? compareText(aValue, bValue)
        : (aValue as number) - (bValue as number);
    if (primary !== 0) return descending ? -primary : primary;
  }
  if (a.id !== b.id) return a.id - b.id;
  const bkey = compareText(a.bkey, b.bkey);
  if (bkey !== 0) return bkey;
  return compareText(a.sfx, b.sfx);
}

function outputRow(row: HouseItemRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    url: itemUrl(row.id),
    quality: row.quality,
    bkey: row.bkey,
    sfx: row.sfx,
    item_class: row.itemClass,
    item_subclass: row.itemSubclass,
    item_level: row.itemLevel,
    required_level: row.requiredLevel,
    icon: row.icon ?? null,
    ...moneyPair("min_price", row.minPriceCopper),
    ...moneyPair("market_value", row.marketValueCopper),
    ...moneyPair("median", row.medianCopper),
    quantity: row.quantity,
    auctions: row.auctions,
    change_24_percent: row.change24Percent ?? null,
  };
}

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const market = await resolveMarketArg(deps, {
    region: args.region,
    realm: args.realm,
    faction: args.faction,
  });

  const query = optStringArg(args.query, "query")?.trim().toLowerCase();
  const quality = intArg(args.quality, "quality", { min: 0, max: 7 });
  const itemClass = intArg(args.item_class, "item_class", { min: 0 });
  const minItemLevel = intArg(args.min_item_level, "min_item_level", { min: 0 });
  const maxItemLevel = intArg(args.max_item_level, "max_item_level", { min: 0 });
  if (minItemLevel !== undefined && maxItemLevel !== undefined && minItemLevel > maxItemLevel) {
    throw new UmbralError(
      "validation",
      `min_item_level (${minItemLevel}) must not exceed max_item_level (${maxItemLevel}).`,
    );
  }
  const minPrice = intArg(args.min_price, "min_price", { min: 0 });
  const maxPrice = intArg(args.max_price, "max_price", { min: 0 });
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    throw new UmbralError(
      "validation",
      `min_price (${minPrice}) must not exceed max_price (${maxPrice}).`,
    );
  }
  const minQuantity = intArg(args.min_quantity, "min_quantity", { min: 0 });

  const rawSort = args.sort ?? "id";
  const descending = rawSort.startsWith("-");
  const sortKey = (descending ? rawSort.slice(1) : rawSort) as SortKey;
  if (!(SORT_KEYS as readonly string[]).includes(sortKey)) {
    throw new UmbralError(
      "validation",
      `sort must be one of ${SORT_KEYS.join(", ")} (prefix "-" for descending); got ${JSON.stringify(rawSort)}.`,
    );
  }

  const view = await deps.store.getHouseItems(market);
  const filtered = view.items.rows.filter((row) => {
    if (
      query &&
      !row.name.toLowerCase().includes(query) &&
      !(row.nameEn?.toLowerCase().includes(query) ?? false)
    ) {
      return false;
    }
    if (quality !== undefined && row.quality !== quality) return false;
    if (itemClass !== undefined && row.itemClass !== itemClass) return false;
    if (minItemLevel !== undefined && row.itemLevel < minItemLevel) return false;
    if (maxItemLevel !== undefined && row.itemLevel > maxItemLevel) return false;
    if (minPrice !== undefined && (row.minPriceCopper === null || row.minPriceCopper < minPrice)) {
      return false;
    }
    if (maxPrice !== undefined && (row.minPriceCopper === null || row.minPriceCopper > maxPrice)) {
      return false;
    }
    if (minQuantity !== undefined && row.quantity < minQuantity) return false;
    return true;
  });
  filtered.sort((a, b) => compareRows(a, b, sortKey, descending));

  return buildPagedResult(filtered.map(outputRow), {
    limit: args.limit,
    offset: args.offset,
    make: (pageRows, page) => ({
      ...metaFor(deps, {
        market: marketSummaryOf(market),
        publishedAtUnixSec: view.publishedAtUnixSec,
      }),
      rows: pageRows,
      page,
    }),
  });
}

export const houseItemsTool: ToolDef<typeof schema> = {
  name: "umbral_house_items",
  description:
    "Browse one house's current listings, filtered and sorted server-side and paged. Arguments: region/realm/faction (market), query (name text), quality (0-7), item_class, min_item_level/max_item_level, min_price/max_price (copper, on the lowest buyout), min_quantity, sort (id|name|quality|item_level|min_price|market_value|median|quantity|auctions, '-' prefix = descending; ties break by id then variant key), limit/offset.",
  schema,
  jsonSchema,
  handler,
};
