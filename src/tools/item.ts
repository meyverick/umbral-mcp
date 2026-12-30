import { z } from "zod";

import { buildPagedResult, itemUrl } from "../format.ts";
import { parseSearchResponse } from "../parse.ts";
import { resolveSearchItemName } from "../resolve.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { assertSearchableQuery } from "./search.ts";
import {
  AVERAGE_ROUNDING_NOTE,
  hasFractionalMoney,
  isoFromUnix,
  metaFor,
  moneyPair,
  nowOf,
  parseItemRef,
  parseToolArgs,
  resolveRegionArg,
  staleAt,
  type ToolDeps,
} from "./shared.ts";

const schema = z.object({
  item: z.union([z.number(), z.string()]).optional(),
  region: z.string().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    item: {
      type: ["string", "number"],
      description: "Item id or exact item name (required)",
    },
    region: {
      type: "string",
      enum: ["eu", "us"],
      description: "Market region (default: UMBRAL_REGION)",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Price rows per page (default 20, maximum 200)",
    },
    offset: {
      type: "integer",
      minimum: 0,
      description: "Offset into the price rows (upstream order)",
    },
  },
  required: ["item"],
};

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const region = resolveRegionArg(deps, args.region);
  const ref = parseItemRef(args.item);

  let id: number;
  if (ref.kind === "id") {
    id = ref.id;
  } else {
    assertSearchableQuery(ref.name, "item name");
    const raw = await deps.client.getJson("/api/forever/v1/search", { q: ref.name, limit: 50 });
    id = resolveSearchItemName(ref.name, parseSearchResponse(raw).items);
  }

  const response = await deps.store.getItem(region, id);
  const nowMs = nowOf(deps);
  const priceRows = response.prices.map((price) => ({
    house_id: price.houseId,
    set: price.set,
    label: price.label,
    faction: price.faction,
    bkey: price.bkey,
    sfx: price.sfx,
    ...moneyPair("min_price", price.minPriceCopper),
    ...moneyPair("market_value", price.marketValueCopper),
    ...moneyPair("median", price.medianCopper),
    quantity: price.quantity,
    auctions: price.auctions,
    published_at: isoFromUnix(price.publishedUnixSec),
    published_at_unix: price.publishedUnixSec,
    stale: staleAt(price.publishedUnixSec, nowMs),
    scanned_at: price.scannedUnixSec !== undefined ? isoFromUnix(price.scannedUnixSec) : null,
  }));
  const oldestPublished =
    response.prices.length > 0
      ? Math.min(...response.prices.map((price) => price.publishedUnixSec))
      : undefined;

  const item = {
    id: response.item.id,
    name: response.item.name,
    quality: response.item.quality,
    url: itemUrl(response.item.id),
    item_level: response.item.itemLevel,
    required_level: response.item.requiredLevel,
    item_class: response.item.itemClass,
    item_subclass: response.item.itemSubclass,
    inventory: response.item.inventory ?? null,
    icon: response.item.icon ?? null,
  };
  const tsm = response.tsm
    ? {
        sales_scope: "region-wide estimates",
        sold_per_day: response.tsm.soldPerDay ?? null,
        sale_rate: response.tsm.saleRate ?? null,
        ...moneyPair("avg_sale", response.tsm.avgSaleCopper),
        ...moneyPair("market", response.tsm.marketCopper),
        ...moneyPair("historical", response.tsm.historicalCopper),
        published_at:
          response.tsm.publishedUnixSec !== undefined && response.tsm.publishedUnixSec !== null
            ? isoFromUnix(response.tsm.publishedUnixSec)
            : null,
      }
    : null;
  const tsmFractional = response.tsm
    ? hasFractionalMoney([
        response.tsm.avgSaleCopper,
        response.tsm.marketCopper,
        response.tsm.historicalCopper,
      ])
    : false;

  return buildPagedResult(priceRows, {
    limit: args.limit,
    offset: args.offset,
    make: (pageRows, page) => ({
      ...metaFor(deps, { publishedAtUnixSec: oldestPublished ?? null }),
      market: { region },
      item,
      prices: pageRows,
      page,
      tsm,
      ...(tsmFractional ? { notes: [AVERAGE_ROUNDING_NOTE] } : {}),
    }),
  });
}

export const itemTool: ToolDef<typeof schema> = {
  name: "umbral_item",
  description:
    "Get one item's current price in every house of a region — one row per variant (its own bkey/suffix), in upstream order — plus its sales figures. Arguments: item (id or exact name, required), region (eu|us; from UMBRAL_REGION when omitted), limit/offset (price rows per page, default 20, maximum 200).",
  schema,
  jsonSchema,
  handler,
};
