import { z } from "zod";

import { UmbralError } from "../errors.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import {
  AVERAGE_ROUNDING_NOTE,
  hasFractionalMoney,
  isoFromUnix,
  marketSummaryOf,
  metaFor,
  moneyPair,
  parseToolArgs,
  resolveItemIdForHouse,
  resolveMarketArg,
  type ToolDeps,
} from "./shared.ts";

const schema = z.object({
  item: z.union([z.number(), z.string()]).optional(),
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
  period: z.string().optional(),
  bkey: z.string().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    item: { type: ["string", "number"], description: "Item id or exact item name (required)" },
    region: { type: "string", enum: ["eu", "us"] },
    realm: { type: "string", enum: ["normal", "pve", "pvp", "rp", "rppvp"] },
    faction: {
      type: "string",
      enum: ["alliance", "horde", "neutral"],
      description: "neutral = Blackwater",
    },
    period: { type: "string", enum: ["24h", "7d", "30d", "all"], description: "Default 7d" },
    bkey: { type: "string", description: "One variant's key; empty string = plain item" },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Points per page (default 20, maximum 200)",
    },
    offset: { type: "integer", minimum: 0 },
  },
  required: ["item"],
};

const PERIODS = ["24h", "7d", "30d", "all"] as const;
type Period = (typeof PERIODS)[number];

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const market = await resolveMarketArg(deps, {
    region: args.region,
    realm: args.realm,
    faction: args.faction,
  });
  const id = await resolveItemIdForHouse(deps, market, args.item);

  const periodValue = args.period ?? "7d";
  if (!(PERIODS as readonly string[]).includes(periodValue)) {
    throw new UmbralError(
      "validation",
      `period must be one of ${PERIODS.join(", ")}; got ${JSON.stringify(periodValue)}.`,
    );
  }
  const period = periodValue as Period;

  const response = await deps.store.getItemHistory(market, id, period, args.bkey);
  // Newest points first, whatever order upstream returned them in.
  const pointsNewestFirst = [...response.points].sort((a, b) => b.tsUnixSec - a.tsUnixSec);
  const rows = pointsNewestFirst.map((point) => ({
    ts: point.tsUnixSec,
    time: isoFromUnix(point.tsUnixSec),
    ...moneyPair("min_price", point.minPriceCopper),
    ...moneyPair("market_value", point.marketValueCopper),
    ...moneyPair("median", point.medianCopper),
    quantity: point.quantity,
  }));
  const fractional = hasFractionalMoney(
    response.points.flatMap((p) => [p.minPriceCopper, p.marketValueCopper, p.medianCopper]),
  );

  return buildPagedResult(rows, {
    limit: args.limit,
    offset: args.offset,
    make: (pageRows, page) => ({
      ...metaFor(deps, {
        market: marketSummaryOf(market),
        publishedAtUnixSec: market.publishedAtUnixSec ?? null,
      }),
      item: { id, url: itemUrl(id) },
      house_id: market.houseId,
      period,
      order: "newest_first",
      resolution: response.resolution === "1h" ? "hourly" : "daily",
      resolution_unit: response.resolution,
      ...(args.bkey !== undefined ? { bkey: args.bkey } : {}),
      ...(fractional ? { notes: [AVERAGE_ROUNDING_NOTE] } : {}),
      rows: pageRows,
      page,
    }),
  });
}

export const itemHistoryTool: ToolDef<typeof schema> = {
  name: "umbral_item_history",
  description:
    "Get one item's price history in one house: hourly points for 24h/7d, daily points for 30d/all (the result states the resolution), paged like other lists (default 20, maximum 200). Arguments: item (id or exact name, required), region/realm/faction (market), period (24h|7d|30d|all, default 7d), bkey (one variant; empty = plain item), limit/offset.",
  schema,
  jsonSchema,
  handler,
};
