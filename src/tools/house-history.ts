import { z } from "zod";

import { UmbralError } from "../errors.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import {
  AVERAGE_ROUNDING_NOTE,
  hasFractionalMoney,
  intArg,
  isoFromUnix,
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
  item_ids: z.array(z.union([z.number(), z.string()])).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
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
    item_ids: {
      type: "array",
      items: { type: ["string", "number"] },
      description: "Only these item ids",
    },
    from: {
      type: "string",
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "First day, YYYY-MM-DD UTC inclusive",
    },
    to: {
      type: "string",
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "Last day, YYYY-MM-DD UTC inclusive",
    },
    limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 20" },
    offset: { type: "integer", minimum: 0 },
  },
};

const DAY_SECONDS = 86_400;

/** Parses a YYYY-MM-DD day argument to its unix-seconds start (00:00 UTC). */
function parseDayArg(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    throw new UmbralError(
      "validation",
      `${name} must be a YYYY-MM-DD date; got ${JSON.stringify(value)}.`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new UmbralError(
      "validation",
      `${name} is not a real calendar date: ${JSON.stringify(value)}.`,
    );
  }
  return Math.floor(date.getTime() / 1000);
}

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const market = await resolveMarketArg(deps, {
    region: args.region,
    realm: args.realm,
    faction: args.faction,
  });

  const fromSec = parseDayArg(optStringArg(args.from, "from"), "from");
  const toSec = parseDayArg(optStringArg(args.to, "to"), "to");
  if (fromSec !== undefined && toSec !== undefined && fromSec > toSec) {
    throw new UmbralError("validation", `from (${args.from}) must not be after to (${args.to}).`);
  }

  let itemFilter: Set<number> | undefined;
  if (args.item_ids !== undefined) {
    itemFilter = new Set(
      args.item_ids.map((entry, i) => intArg(entry, `item_ids[${i}]`, { min: 1 }) as number),
    );
  }

  const view = await deps.store.getHouseHistory(market);
  const days = view.history.days;
  const dayIndexes = days
    .map((_day, index) => index)
    .filter((index) => {
      const day = days[index] as number;
      if (fromSec !== undefined && day < fromSec) return false;
      if (toSec !== undefined && day >= toSec + DAY_SECONDS) return false;
      return true;
    });

  const fractional = hasFractionalMoney(
    [...view.history.byItemId.values()].flatMap((dayValues) =>
      dayValues.flatMap((v) =>
        v === null ? [] : [v.minPriceCopper, v.marketValueCopper, v.medianCopper],
      ),
    ),
  );

  const rows = [...view.history.byItemId.entries()]
    .filter(([id]) => itemFilter === undefined || itemFilter.has(id))
    .sort(([a], [b]) => a - b)
    .map(([id, dayValues]) => ({
      id,
      url: itemUrl(id),
      values: dayIndexes.map((index) => {
        const day = days[index] as number;
        const value = dayValues[index] ?? null;
        if (value === null) return null;
        return {
          date: isoFromUnix(day).slice(0, 10),
          ...moneyPair("min_price", value.minPriceCopper),
          ...moneyPair("market_value", value.marketValueCopper),
          ...moneyPair("median", value.medianCopper),
          quantity: value.quantity,
        };
      }),
    }));

  return buildPagedResult(rows, {
    limit: args.limit,
    offset: args.offset,
    make: (pageRows, page) => ({
      ...metaFor(deps, {
        market: marketSummaryOf(market),
        publishedAtUnixSec: view.publishedAtUnixSec,
      }),
      ...(fractional ? { notes: [AVERAGE_ROUNDING_NOTE] } : {}),
      days: dayIndexes.map((index) => ({
        date: isoFromUnix(days[index] as number).slice(0, 10),
        ts: days[index] as number,
      })),
      rows: pageRows,
      page,
    }),
  });
}

export const houseHistoryTool: ToolDef<typeof schema> = {
  name: "umbral_house_history",
  description:
    "Browse one house's daily price values per item (null for a day without listings), paged by item id. Daily market/median values are averaged prices, rounded to the nearest copper. Arguments: region/realm/faction (market), item_ids (only these items), from/to (YYYY-MM-DD UTC days, inclusive), limit/offset.",
  schema,
  jsonSchema,
  handler,
};
