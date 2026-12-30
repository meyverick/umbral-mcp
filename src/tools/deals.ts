import { z } from "zod";

import { auctionCutPercent, saleProceedsCopper } from "../analysis/fees.ts";
import { usualPriceBeforeLatest } from "../analysis/market-signals.ts";
import { listedDaysInWindow, thinSkipRule } from "../analysis/thin.ts";
import { UmbralError } from "../errors.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import {
  analysisMeta,
  buildAnalysisSnapshots,
  parseMinListedDaysArg,
  parseMinSoldPerDayArg,
  signedMoneyPair,
} from "./analysis-shared.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { moneyPair, parseToolArgs, type ToolDeps } from "./shared.ts";

const schema = z.object({
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
  min_discount: z.number().optional(),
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
    min_discount: {
      type: "number",
      minimum: 0,
      maximum: 100,
      description: "Minimum percent below the usual price (default 30)",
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
      description: "Deal rows per page (default 20)",
    },
    offset: { type: "integer", minimum: 0 },
  },
};

function parseMinDiscountArg(value: unknown): number {
  if (value === undefined || value === null) return 30;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new UmbralError(
      "validation",
      `min_discount must be a number between 0 and 100 (percent); got ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const minDiscount = parseMinDiscountArg(args.min_discount);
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
    no_lowest_price: 0,
    no_usual_price: 0,
    below_min_discount: 0,
    thin_sold_per_day: 0,
    thin_unknown_sales: 0,
    thin_listed_days: 0,
  };

  interface DealRow {
    wire: Record<string, unknown>;
    discountPercent: number;
    profit: number;
    id: number;
  }
  const deals: DealRow[] = [];
  for (const [itemId, rows] of snapshots.ctx.rowsById) {
    const plain = rows.find((row) => row.bkey === "");
    if (!plain || plain.minPriceCopper === null) {
      skipped.no_lowest_price += 1;
      continue;
    }
    const usualRaw = usualPriceBeforeLatest(history, itemId);
    if (usualRaw === null || usualRaw <= 0) {
      skipped.no_usual_price += 1;
      continue;
    }
    const usualPrice = Math.round(usualRaw);
    const discountPercent = ((usualPrice - plain.minPriceCopper) / usualPrice) * 100;
    if (discountPercent < minDiscount) {
      skipped.below_min_discount += 1;
      continue;
    }
    const soldPerDay = plain.soldPerDay ?? null;
    const listedDays = listedDaysInWindow(history, itemId);
    const thinRule = thinSkipRule(soldPerDay, listedDays, { minSoldPerDay, minListedDays });
    if (thinRule === "sold_per_day") skipped.thin_sold_per_day += 1;
    else if (thinRule === "unknown_sales") skipped.thin_unknown_sales += 1;
    else if (thinRule === "listed_days") skipped.thin_listed_days += 1;
    if (thinRule) continue;

    const profit = saleProceedsCopper(usualPrice, snapshots.market.faction) - plain.minPriceCopper;
    deals.push({
      discountPercent,
      profit,
      id: itemId,
      wire: {
        id: itemId,
        url: itemUrl(itemId),
        name: plain.name,
        // Explicit price bases: buy at the lowest buyout; the usual
        // price is the median daily market value of the previous
        // 14 days (today excluded).
        buy_price_basis: "lowest_buyout",
        usual_price_basis: "median_daily_market_value_previous_14_days",
        ...moneyPair("lowest_price", plain.minPriceCopper),
        ...moneyPair("usual_price", usualPrice),
        // What the plain item goes for now (current market value),
        // beside the usual price the profit is calculated against.
        ...moneyPair("market_value", plain.marketValueCopper),
        discount_percent: Math.round(discountPercent * 100) / 100,
        ...signedMoneyPair("profit", profit),
        listed_quantity: plain.quantity,
        sales_per_day: soldPerDay,
        listed_days_last_14: listedDays,
      },
    });
  }
  deals.sort((a, b) => b.discountPercent - a.discountPercent || b.profit - a.profit || a.id - b.id);

  return buildPagedResult(
    deals.map((deal) => deal.wire),
    {
      limit: args.limit,
      offset: args.offset,
      make: (pageRows, page) => ({
        ...analysisMeta(deps, snapshots),
        buy_price_basis: "lowest_buyout",
        usual_price_basis: "median_daily_market_value_previous_14_days",
        auction_cut_percent: auctionCutPercent(snapshots.market.faction),
        min_discount: minDiscount,
        min_sold_per_day: minSoldPerDay,
        min_listed_days: minListedDays,
        skipped,
        notes: [
          "Sales per day figures are region-wide estimates.",
          "profit assumes the price returns to usual_price; compare it with market_value (the current market value).",
        ],
        rows: pageRows,
        page,
      }),
    },
  );
}

export const dealsTool: ToolDef<typeof schema> = {
  name: "umbral_deals",
  description:
    "List items whose lowest buyout is at least min_discount% (default 30) below their usual price — the median daily market value of the 14 days before the current day — with the resale profit after the selling house's cut. Each row also carries market_value, what the item goes for now: profit assumes the price returns to usual_price, so compare the two before buying. Thin markets are skipped by default (min 1 sale/day and 7 listed days of the last 14, adjustable) with per-rule skip counts. Arguments: region/realm/faction (market), min_discount, min_sold_per_day/min_listed_days, limit/offset.",
  schema,
  jsonSchema,
  handler,
};
