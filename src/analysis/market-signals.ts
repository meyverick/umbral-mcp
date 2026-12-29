// Pure calculations for the market-signal tools (design decision 6):
// usual price = median daily market value of the 14 days before the
// current day; trends compare the median of the listed values in the
// last 3 days of a window with those in its first 3 days.

import type { HouseHistorySnapshot } from "../types.ts";

const DAY_SECONDS = 86_400;

/** Median of a numeric list (mean of the two middles for even counts), or null when empty. */
export function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] as number;
  return ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/**
 * Usual price for deals: median daily market value over the 14 days
 * before the snapshot's latest (current) day. Only listed values count.
 */
export function usualPriceBeforeLatest(
  history: HouseHistorySnapshot | undefined,
  itemId: number,
): number | null {
  if (!history || history.days.length === 0) return null;
  const latest = history.days[history.days.length - 1] as number;
  const windowStart = latest - 14 * DAY_SECONDS;
  const values = history.byItemId.get(itemId);
  if (!values) return null;
  const listed: number[] = [];
  for (let i = 0; i < history.days.length; i += 1) {
    const day = history.days[i] as number;
    if (day < windowStart || day >= latest) continue;
    const dayValue = values[i];
    if (dayValue && dayValue.marketValueCopper !== null) listed.push(dayValue.marketValueCopper);
  }
  return medianOf(listed);
}

export interface TrendEnds {
  firstMedian: number | null;
  lastMedian: number | null;
}

/**
 * Medians of the listed market values in the first 3 and last 3 days
 * of the most recent `windowDays`-day window (ending at the latest
 * snapshot day). A null end means no listed values at that end.
 */
export function trendEnds(
  history: HouseHistorySnapshot | undefined,
  itemId: number,
  windowDays: number,
): TrendEnds {
  if (!history || history.days.length === 0) return { firstMedian: null, lastMedian: null };
  const latest = history.days[history.days.length - 1] as number;
  const windowStart = latest - (windowDays - 1) * DAY_SECONDS;
  const values = history.byItemId.get(itemId);
  const windowIndexes: number[] = [];
  for (let i = 0; i < history.days.length; i += 1) {
    if ((history.days[i] as number) >= windowStart) windowIndexes.push(i);
  }
  const listedAt = (indexes: readonly number[]): number[] => {
    if (!values) return [];
    const out: number[] = [];
    for (const i of indexes) {
      const dayValue = values[i];
      if (dayValue && dayValue.marketValueCopper !== null) out.push(dayValue.marketValueCopper);
    }
    return out;
  };
  return {
    firstMedian: medianOf(listedAt(windowIndexes.slice(0, 3))),
    lastMedian: medianOf(listedAt(windowIndexes.slice(-3))),
  };
}
