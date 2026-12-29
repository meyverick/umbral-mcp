// Thin-market rules for ranked results (analysis spec: "Thin markets
// are excluded"): by default an item is skipped when it sells less
// than once a day, when its sales figure is unknown, or when it was
// listed on fewer than 7 of the last 14 days. Both numeric thresholds
// are adjustable; the unknown-sales rule applies only while the
// sold-per-day threshold is above zero (relaxing it to 0 lets the item
// appear with its sales figure shown as unknown/null).

import type { HouseHistorySnapshot } from "../types.ts";
import { LISTED_WINDOW_DAYS } from "./fees.ts";

const DAY_SECONDS = 86_400;

/**
 * Days with listings inside the last `LISTED_WINDOW_DAYS` days of the
 * history snapshot (relative to its latest day). A day counts only
 * when its daily value is present with quantity > 0. Items absent
 * from the snapshot were listed on none of those days.
 */
export function listedDaysInWindow(
  history: HouseHistorySnapshot | undefined,
  itemId: number,
): number {
  if (!history || history.days.length === 0) return 0;
  const latest = history.days[history.days.length - 1] as number;
  const windowStart = latest - (LISTED_WINDOW_DAYS - 1) * DAY_SECONDS;
  const values = history.byItemId.get(itemId);
  if (!values) return 0;
  let listed = 0;
  for (let i = 0; i < history.days.length; i += 1) {
    if ((history.days[i] as number) < windowStart) continue;
    const dayValue = values[i];
    if (dayValue && dayValue.quantity !== null && dayValue.quantity > 0) listed += 1;
  }
  return listed;
}

export interface ThinThresholds {
  minSoldPerDay: number;
  minListedDays: number;
}

export type ThinSkipRule = "sold_per_day" | "unknown_sales" | "listed_days";

/**
 * The first thin-market rule an item fails, or null when it passes.
 * Sales figures are TSM region-wide estimates (labelled by callers).
 */
export function thinSkipRule(
  soldPerDay: number | null | undefined,
  listedDays: number,
  thresholds: ThinThresholds,
): ThinSkipRule | null {
  if (thresholds.minSoldPerDay > 0) {
    if (soldPerDay === null || soldPerDay === undefined || !Number.isFinite(soldPerDay)) {
      return "unknown_sales";
    }
    if (soldPerDay < thresholds.minSoldPerDay) return "sold_per_day";
  }
  if (listedDays < thresholds.minListedDays) return "listed_days";
  return null;
}
