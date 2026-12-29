// Price basis and auction-house fees (analysis spec: "Price basis and
// auction fees", design decisions 5-6). Analysis tools price buying at
// market value unless `price_basis` selects `lowest` or `median`, and
// selling proceeds are reduced by the selling house's cut.

import { UmbralError } from "../errors.ts";
import type { Faction, HouseItemRow } from "../types.ts";

export const PRICE_BASES = ["market", "lowest", "median"] as const;
export type PriceBasis = (typeof PRICE_BASES)[number];

export const DEFAULT_PRICE_BASIS: PriceBasis = "market";

/** Shares of the default thin-market thresholds (design decision 6). */
export const DEFAULT_MIN_SOLD_PER_DAY = 1;
export const DEFAULT_MIN_LISTED_DAYS = 7;
export const LISTED_WINDOW_DAYS = 14;

export function auctionCutPercent(faction: Faction): number {
  return faction === "neutral" ? 15 : 5;
}

function requireCopper(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new UmbralError(
      "validation",
      `${what} must be a non-negative integer copper amount; got ${String(value)}.`,
    );
  }
  return value;
}

/**
 * Auction cut in copper: floor(price * percent / 100) in integer
 * arithmetic (BigInt, so no floating-point drift). Umbral states the
 * cut "rounds down" (https://umbralmarket.com/forever/auction-houses);
 * this floor rule is NOT confirmed with an odd-price sale in game.
 */
export function auctionCutCopper(priceCopper: number, percent: number): number {
  requireCopper(priceCopper, "price");
  if (!Number.isSafeInteger(percent) || percent < 0 || percent > 100) {
    throw new UmbralError(
      "validation",
      `auction cut percent must be an integer between 0 and 100; got ${String(percent)}.`,
    );
  }
  return Number((BigInt(priceCopper) * BigInt(percent)) / 100n);
}

/** Sale proceeds after the house cut. The refundable deposit is never subtracted. */
export function saleProceedsCopper(priceCopper: number, faction: Faction): number {
  return priceCopper - auctionCutCopper(priceCopper, auctionCutPercent(faction));
}

/**
 * The plain (un-suffixed) row for an item id: variants carry a non-empty
 * `bkey`; the plain item is the row with `bkey === ""`. An item listed
 * only with suffixes has no plain row and therefore no single price.
 */
export function plainRow(rows: readonly HouseItemRow[] | undefined): HouseItemRow | undefined {
  return rows?.find((row) => row.bkey === "");
}

/** Unit price of one plain row under a price basis (null when that price is absent). */
export function priceFromRow(row: HouseItemRow, basis: PriceBasis): number | null {
  switch (basis) {
    case "lowest":
      return row.minPriceCopper;
    case "median":
      return row.medianCopper;
    case "market":
      return row.marketValueCopper;
  }
}
