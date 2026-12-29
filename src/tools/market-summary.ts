import { z } from "zod";

import { listedDaysInWindow, thinSkipRule } from "../analysis/thin.ts";
import { itemUrl } from "../format.ts";
import type { HouseItemRow } from "../types.ts";
import {
  analysisMeta,
  buildAnalysisSnapshots,
  fitUniformSections,
  parseMinListedDaysArg,
  parseMinSoldPerDayArg,
} from "./analysis-shared.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { intArg, moneyPair, parseToolArgs, type ToolDeps } from "./shared.ts";

const schema = z.object({
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
  min_sold_per_day: z.number().optional(),
  min_listed_days: z.number().optional(),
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
      description: "neutral = Blackwater (15% auction cut; faction houses 5%)",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Rows per section (risers, fallers, most traded), default 20",
    },
    offset: {
      type: "integer",
      minimum: 0,
      description: "Offset applied to every section (default 0)",
    },
    min_sold_per_day: {
      type: "number",
      minimum: 0,
      description:
        "Thin-market rule: skip items selling less than this per day (default 1; 0 also admits unknown sales figures)",
    },
    min_listed_days: {
      type: "integer",
      minimum: 0,
      maximum: 14,
      description:
        "Thin-market rule: skip items listed on fewer than this many of the last 14 days (default 7)",
    },
  },
};

const DEFAULT_SECTION_LIMIT = 20;

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const sectionLimit = intArg(args.limit, "limit", { min: 1, max: 200 }) ?? DEFAULT_SECTION_LIMIT;
  const minSoldPerDay = parseMinSoldPerDayArg(args.min_sold_per_day);
  const minListedDays = parseMinListedDaysArg(args.min_listed_days);
  const snapshots = await buildAnalysisSnapshots(
    deps,
    { region: args.region, realm: args.realm, faction: args.faction },
    {
      priceBasis: "market",
      intermediates: "none",
      overridesRaw: undefined,
      needsHistory: true,
      needsRecipes: false,
    },
  );
  const history = snapshots.historyView?.history;
  const allRows = snapshots.itemsView.items.rows;

  const skipped = {
    no_plain_row: 0,
    thin_sold_per_day: 0,
    thin_unknown_sales: 0,
    thin_listed_days: 0,
  };
  interface Eligible {
    row: HouseItemRow;
    soldPerDay: number | null;
  }
  const eligible: Eligible[] = [];
  for (const [itemId, rows] of snapshots.ctx.rowsById) {
    const plain = rows.find((row) => row.bkey === "");
    if (!plain) {
      skipped.no_plain_row += 1;
      continue;
    }
    const soldPerDay = plain.soldPerDay ?? null;
    const listedDays = listedDaysInWindow(history, itemId);
    const thinRule = thinSkipRule(soldPerDay, listedDays, { minSoldPerDay, minListedDays });
    if (thinRule === "sold_per_day") skipped.thin_sold_per_day += 1;
    else if (thinRule === "unknown_sales") skipped.thin_unknown_sales += 1;
    else if (thinRule === "listed_days") skipped.thin_listed_days += 1;
    if (thinRule) continue;
    eligible.push({ row: plain, soldPerDay });
  }

  const changeRow = ({ row, soldPerDay }: Eligible): Record<string, unknown> => ({
    id: row.id,
    url: itemUrl(row.id),
    name: row.name,
    change_24_percent: row.change24Percent ?? null,
    sales_per_day: soldPerDay,
    ...moneyPair("market_value", row.marketValueCopper),
    ...moneyPair("min_price", row.minPriceCopper),
  });
  const withChange = eligible.filter(
    (entry) => entry.row.change24Percent !== null && entry.row.change24Percent !== undefined,
  );
  const risersAll = withChange
    .filter((entry) => (entry.row.change24Percent as number) > 0)
    .sort(
      (a, b) =>
        (b.row.change24Percent as number) - (a.row.change24Percent as number) ||
        a.row.id - b.row.id,
    )
    .map(changeRow);
  const fallersAll = withChange
    .filter((entry) => (entry.row.change24Percent as number) < 0)
    .sort(
      (a, b) =>
        (a.row.change24Percent as number) - (b.row.change24Percent as number) ||
        a.row.id - b.row.id,
    )
    .map(changeRow);

  const mostTradedAll = eligible
    .filter((entry) => entry.soldPerDay !== null && entry.row.marketValueCopper !== null)
    .map((entry) => ({
      entry,
      tradedValue: (entry.soldPerDay as number) * (entry.row.marketValueCopper as number),
    }))
    .sort((a, b) => b.tradedValue - a.tradedValue || a.entry.row.id - b.entry.row.id)
    .map(({ entry, tradedValue }) => ({
      id: entry.row.id,
      url: itemUrl(entry.row.id),
      name: entry.row.name,
      sales_per_day: entry.soldPerDay,
      ...moneyPair("market_value", entry.row.marketValueCopper),
      ...moneyPair("traded_value", Math.round(tradedValue)),
    }));

  // Uniform section paging: one page size k for every section and one
  // identical next_offset, so walking pages never repeats a row.
  const offset = intArg(args.offset, "offset", { min: 0 }) ?? 0;
  return fitUniformSections(
    [risersAll, fallersAll, mostTradedAll],
    offset,
    sectionLimit,
    (pages, infos) => ({
      ...analysisMeta(deps, snapshots),
      item_count: snapshots.ctx.rowsById.size,
      listing_count: allRows.reduce((sum, row) => sum + row.auctions, 0),
      listed_units: allRows.reduce((sum, row) => sum + row.quantity, 0),
      risers: pages[0],
      fallers: pages[1],
      most_traded: pages[2],
      risers_page: infos[0],
      fallers_page: infos[1],
      most_traded_page: infos[2],
      next_offset: infos[0]?.next_offset ?? null,
      truncated: infos.some((info) => info.truncated),
      skipped,
      notes: ["Sales per day figures are region-wide estimates."],
    }),
  );
}

export const marketSummaryTool: ToolDef<typeof schema> = {
  name: "umbral_market_summary",
  description:
    "Summarize one house: publish time (in the shared metadata), item and listing counts, the biggest 24-hour risers and fallers (chg24), and the most traded items by value (sales per day x market value). Each section is capped by limit (default 20). Thin markets are skipped by default (min 1 sale/day and 7 listed days of the last 14, adjustable) with per-rule skip counts. Arguments: region/realm/faction (market), limit, offset (applies to every section), min_sold_per_day/min_listed_days.",
  schema,
  jsonSchema,
  handler,
};
