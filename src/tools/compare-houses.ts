import { z } from "zod";

import { buildCostContext, plainPrice } from "../analysis/engine.ts";
import { auctionCutPercent, saleProceedsCopper } from "../analysis/fees.ts";
import { usualPriceBeforeLatest } from "../analysis/market-signals.ts";
import { listedDaysInWindow, thinSkipRule } from "../analysis/thin.ts";
import { UmbralError } from "../errors.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import type { Faction, HouseHistorySnapshot, SelectedMarket } from "../types.ts";
import {
  buildAnalysisSnapshots,
  oldestPublishedAtUnixSec,
  parseMinListedDaysArg,
  parseMinSoldPerDayArg,
  parsePriceBasisArg,
} from "./analysis-shared.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import {
  isoFromUnix,
  marketSummaryOf,
  metaFor,
  moneyPair,
  nowOf,
  optStringArg,
  parseToolArgs,
  resolveMarketArg,
  staleAt,
  type ToolDeps,
} from "./shared.ts";

const schema = z.object({
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
  compare_with: z.string().optional(),
  price_basis: z.string().optional(),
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
      description: "Chosen house faction; neutral = Blackwater",
    },
    compare_with: {
      type: "string",
      enum: ["alliance", "horde", "neutral"],
      description:
        "Other faction to compare with (default neutral; required when faction is neutral)",
    },
    price_basis: {
      type: "string",
      enum: ["market", "lowest", "median"],
      description: "Sell-side price basis (default market). Buys are always at the lowest buyout.",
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
        "Thin-market rule on the selling house: skip items listed there on fewer than this many of the last 14 days (default 7)",
    },
    limit: { type: "integer", minimum: 1, maximum: 200, description: "Rows per page (default 20)" },
    offset: { type: "integer", minimum: 0 },
  },
};

const FACTIONS = ["alliance", "horde", "neutral"] as const;

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const priceBasis = parsePriceBasisArg(args.price_basis);
  const minSoldPerDay = parseMinSoldPerDayArg(args.min_sold_per_day);
  const minListedDays = parseMinListedDaysArg(args.min_listed_days);
  const chosenSnap = await buildAnalysisSnapshots(
    deps,
    { region: args.region, realm: args.realm, faction: args.faction },
    {
      priceBasis,
      intermediates: "none",
      overridesRaw: undefined,
      needsHistory: true,
      needsRecipes: false,
    },
  );
  const chosenMarket = chosenSnap.market;

  const compareRaw = optStringArg(args.compare_with, "compare_with");
  let compareFaction: Faction;
  if (compareRaw === undefined) {
    if (chosenMarket.faction === "neutral") {
      throw new UmbralError(
        "validation",
        "compare_with is required when faction is neutral (Blackwater): pass compare_with as alliance or horde to choose the other house.",
      );
    }
    compareFaction = "neutral";
  } else {
    const normalized = compareRaw.trim().toLowerCase();
    if (!(FACTIONS as readonly string[]).includes(normalized)) {
      throw new UmbralError(
        "validation",
        `compare_with must be one of ${FACTIONS.join(", ")}; got ${JSON.stringify(compareRaw)}.`,
      );
    }
    compareFaction = normalized as Faction;
  }
  if (compareFaction === chosenMarket.faction) {
    throw new UmbralError(
      "validation",
      `compare_with (${compareFaction}) must differ from the chosen faction (${chosenMarket.faction}); comparing a house with itself has no gain.`,
    );
  }

  const otherMarket = await resolveMarketArg(deps, {
    region: chosenMarket.region,
    realm: chosenMarket.realm,
    faction: compareFaction,
  });
  const otherItems = await deps.store.getHouseItems(otherMarket);
  const otherHistory = await deps.store.getHouseHistory(otherMarket);
  const otherCtx = buildCostContext({
    rows: otherItems.items.rows,
    recipes: [],
    priceBasis,
    intermediates: "none",
  });

  interface Side {
    market: SelectedMarket;
    ctx: typeof chosenSnap.ctx;
    history: HouseHistorySnapshot | undefined;
  }
  const chosenSide: Side = {
    market: chosenMarket,
    ctx: chosenSnap.ctx,
    history: chosenSnap.historyView?.history,
  };
  const otherSide: Side = { market: otherMarket, ctx: otherCtx, history: otherHistory.history };
  const directions: Array<{ buy: Side; sell: Side }> = [
    { buy: chosenSide, sell: otherSide },
    { buy: otherSide, sell: chosenSide },
  ];

  const skipped = { thin_sold_per_day: 0, thin_unknown_sales: 0, thin_listed_days: 0 };
  interface GainRow {
    wire: Record<string, unknown>;
    gain: number;
    id: number;
    buyHouseId: number;
  }
  const gains: GainRow[] = [];
  for (const { buy, sell } of directions) {
    for (const [itemId, buyRows] of buy.ctx.rowsById) {
      const buyPlain = buyRows.find((row) => row.bkey === "");
      if (!buyPlain || buyPlain.minPriceCopper === null) continue;
      const sellPriced = plainPrice(sell.ctx, itemId);
      if (!sellPriced.row || sellPriced.price === null) continue;
      const proceeds = saleProceedsCopper(sellPriced.price, sell.market.faction);
      const gain = proceeds - buyPlain.minPriceCopper;
      if (gain <= 0) continue;

      const soldPerDay = sellPriced.row.soldPerDay ?? null;
      const listedDays = listedDaysInWindow(sell.history, itemId);
      const thinRule = thinSkipRule(soldPerDay, listedDays, { minSoldPerDay, minListedDays });
      if (thinRule === "sold_per_day") skipped.thin_sold_per_day += 1;
      else if (thinRule === "unknown_sales") skipped.thin_unknown_sales += 1;
      else if (thinRule === "listed_days") skipped.thin_listed_days += 1;
      if (thinRule) continue;

      gains.push({
        gain,
        id: itemId,
        buyHouseId: buy.market.houseId,
        wire: {
          id: itemId,
          url: itemUrl(itemId),
          name: sellPriced.row.name,
          buy_house_id: buy.market.houseId,
          buy_faction: buy.market.faction,
          sell_house_id: sell.market.houseId,
          sell_faction: sell.market.faction,
          auction_cut_percent: auctionCutPercent(sell.market.faction),
          ...moneyPair("lowest_price", buyPlain.minPriceCopper),
          ...moneyPair("sell_price", sellPriced.price),
          ...moneyPair("proceeds", proceeds),
          ...moneyPair("gain", gain),
          sell_listed_quantity: sellPriced.row.quantity,
          sell_auctions: sellPriced.row.auctions,
          ...moneyPair(
            "sell_usual_price",
            (() => {
              const usual = usualPriceBeforeLatest(sell.history, itemId);
              return usual === null ? null : Math.round(usual);
            })(),
          ),
          sales_per_day: soldPerDay,
          listed_days_last_14: listedDays,
        },
      });
    }
  }
  gains.sort((a, b) => b.gain - a.gain || a.id - b.id || a.buyHouseId - b.buyHouseId);

  const notes: string[] = ["Sales per day figures are region-wide estimates."];
  const pair = new Set([chosenMarket.faction, compareFaction]);
  if (pair.has("alliance") && pair.has("horde")) {
    notes.push("A character of each faction is needed to buy and sell across these houses.");
  }

  return buildPagedResult(
    gains.map((gain) => gain.wire),
    {
      limit: args.limit,
      offset: args.offset,
      make: (pageRows, page) => {
        // Mixed snapshots from two houses: the top-level publish
        // time is the OLDEST across both houses' listings+history,
        // and each house reports its own publish time and stale flag.
        const nowMs = nowOf(deps);
        const chosenPublished = oldestPublishedAtUnixSec([
          chosenSnap.itemsView.publishedAtUnixSec,
          chosenSnap.historyView?.publishedAtUnixSec,
        ]);
        const comparePublished = oldestPublishedAtUnixSec([
          otherItems.publishedAtUnixSec,
          otherHistory.publishedAtUnixSec,
        ]);
        const oldest = oldestPublishedAtUnixSec([chosenPublished, comparePublished]);
        const houseFields = (market: SelectedMarket, published: number | null) => ({
          ...marketSummaryOf(market),
          auction_cut_percent: auctionCutPercent(market.faction),
          published_at: published === null ? null : isoFromUnix(published),
          published_at_unix: published,
          stale: staleAt(published, nowMs),
        });
        return {
          ...metaFor(deps, {
            market: marketSummaryOf(chosenMarket),
            publishedAtUnixSec: oldest,
          }),
          houses: {
            chosen: houseFields(chosenMarket, chosenPublished),
            compare: houseFields(otherMarket, comparePublished),
          },
          compare_with: compareFaction,
          price_basis: priceBasis,
          min_sold_per_day: minSoldPerDay,
          min_listed_days: minListedDays,
          skipped,
          notes,
          rows: pageRows,
          page,
        };
      },
    },
  );
}

export const compareHousesTool: ToolDef<typeof schema> = {
  name: "umbral_compare_houses",
  description:
    "Compare the chosen house with another house of the same region and realm type (compare_with, default neutral/Blackwater; required when the chosen faction is neutral), in both directions: buy at the lowest buyout in one house, sell at the price-basis value (default market) minus the selling house's cut in the other. Rows name buy and sell house/faction and the gain per unit. Thin listed-days are judged on the selling house. Arguments: region/realm/faction (chosen market), compare_with, price_basis, min_sold_per_day/min_listed_days, limit/offset.",
  schema,
  jsonSchema,
  handler,
};
