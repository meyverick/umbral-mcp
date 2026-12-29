import { z } from "zod";

import { trendEnds } from "../analysis/market-signals.ts";
import { listedDaysInWindow, thinSkipRule } from "../analysis/thin.ts";
import { itemUrl, normalizeLimit, normalizeOffset } from "../format.ts";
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
  window: z.number().optional(),
  min_sold_per_day: z.number().optional(),
  min_listed_days: z.number().optional(),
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
      description: "neutral = Blackwater (15% auction cut; faction houses 5%)",
    },
    window: {
      type: "integer",
      minimum: 6,
      maximum: 45,
      description:
        "Window in days (default 7, minimum 6, maximum 45); compares medians of the last 3 vs first 3 days",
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
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description:
        "Rows per section per page (default 20, maximum 200); offset applies to both sections",
    },
    offset: { type: "integer", minimum: 0 },
  },
};

const DEFAULT_WINDOW = 7;
const MIN_WINDOW = 6;
const MAX_WINDOW = 45;

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const windowDays =
    intArg(args.window, "window", { min: MIN_WINDOW, max: MAX_WINDOW }) ?? DEFAULT_WINDOW;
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
  const skipped = {
    missing_end: 0,
    thin_sold_per_day: 0,
    thin_unknown_sales: 0,
    thin_listed_days: 0,
  };

  interface TrendRow {
    wire: Record<string, unknown>;
    changePercent: number;
    absDelta: number;
    id: number;
  }
  const trends: TrendRow[] = [];
  for (const [itemId, rows] of snapshots.ctx.rowsById) {
    const plain = rows.find((row) => row.bkey === "");
    if (!plain) continue;
    const { firstMedian, lastMedian } = trendEnds(history, itemId, windowDays);
    if (firstMedian === null || lastMedian === null || firstMedian <= 0) {
      skipped.missing_end += 1;
      continue;
    }
    const changePercent = ((lastMedian - firstMedian) / firstMedian) * 100;
    // A change that rounds to 0.00% is unchanged, not a riser/faller.
    if (Math.round(changePercent * 100) / 100 === 0) continue;
    const soldPerDay = plain.soldPerDay ?? null;
    const listedDays = listedDaysInWindow(history, itemId);
    const thinRule = thinSkipRule(soldPerDay, listedDays, { minSoldPerDay, minListedDays });
    if (thinRule === "sold_per_day") skipped.thin_sold_per_day += 1;
    else if (thinRule === "unknown_sales") skipped.thin_unknown_sales += 1;
    else if (thinRule === "listed_days") skipped.thin_listed_days += 1;
    if (thinRule) continue;

    trends.push({
      changePercent,
      absDelta: Math.abs(lastMedian - firstMedian),
      id: itemId,
      wire: {
        id: itemId,
        url: itemUrl(itemId),
        name: plain.name,
        direction: changePercent > 0 ? "rising" : "falling",
        ...moneyPair("first_median", Math.round(firstMedian)),
        ...moneyPair("last_median", Math.round(lastMedian)),
        change_percent: Math.round(changePercent * 100) / 100,
        sales_per_day: soldPerDay,
        listed_days_last_14: listedDays,
      },
    });
  }
  // Two sections, strongest first: a single |change%|-sorted list
  // would bury every faller (capped at -100%) behind risers.
  const risersAll = trends
    .filter((trend) => trend.changePercent > 0)
    .sort((a, b) => b.changePercent - a.changePercent || b.absDelta - a.absDelta || a.id - b.id)
    .map((trend) => trend.wire);
  const fallersAll = trends
    .filter((trend) => trend.changePercent < 0)
    .sort((a, b) => a.changePercent - b.changePercent || b.absDelta - a.absDelta || a.id - b.id)
    .map((trend) => trend.wire);

  const limit = normalizeLimit(args.limit);
  const offset = normalizeOffset(args.offset);
  return fitUniformSections([risersAll, fallersAll], offset, limit, (pages, infos) => ({
    ...analysisMeta(deps, snapshots),
    window_days: windowDays,
    min_sold_per_day: minSoldPerDay,
    min_listed_days: minListedDays,
    skipped,
    notes: ["Sales per day figures are region-wide estimates."],
    risers: pages[0],
    fallers: pages[1],
    risers_page: infos[0],
    fallers_page: infos[1],
    next_offset: infos[0]?.next_offset ?? null,
    truncated: (infos[0]?.truncated ?? false) || (infos[1]?.truncated ?? false),
  }));
}

export const trendsTool: ToolDef<typeof schema> = {
  name: "umbral_trends",
  description:
    "List the strongest risers and fallers over a window (default 7 days, minimum 6, maximum 45) in separate risers/fallers sections, each strongest first: median listed market value of the window's last 3 days versus its first 3, with the percentage change. Items with no listed values at either end are skipped and counted; thin markets are skipped by default (min 1 sale/day and 7 listed days of the last 14, adjustable) with per-rule counts. Arguments: region/realm/faction (market), window, min_sold_per_day/min_listed_days, limit/offset (per section).",
  schema,
  jsonSchema,
  handler,
};
