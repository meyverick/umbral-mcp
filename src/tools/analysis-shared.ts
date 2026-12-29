// Shared argument parsing and wire formatting for the analysis tools
// (craft cost, crafting profit, shopping list, price check). Handlers
// fetch the house items/recipes/history snapshots once, resolve every
// item argument inside the house, and let the pure engine in
// src/analysis/ do the arithmetic.

import {
  buildCostContext,
  type CostContext,
  type CostLine,
  type IntermediatesMode,
} from "../analysis/engine.ts";
import {
  auctionCutPercent,
  DEFAULT_MIN_LISTED_DAYS,
  DEFAULT_MIN_SOLD_PER_DAY,
  PRICE_BASES,
  type PriceBasis,
} from "../analysis/fees.ts";
import { cooldownForProduct, cooldownForSpell } from "../data/cooldowns.ts";
import { VENDOR_ENTRIES } from "../data/vendor.ts";
import { UmbralError } from "../errors.ts";
import { formatCopper, itemUrl, MAX_PAYLOAD_CHARS } from "../format.ts";
import { resolveItem } from "../resolve.ts";
import type { HouseHistoryView, HouseItemsView, RecipesView } from "../store.ts";
import type { HouseItemRow, Recipe, SelectedMarket } from "../types.ts";
import { PROFESSIONS } from "./recipes.ts";
import {
  intArg,
  marketSummaryOf,
  metaFor,
  moneyPair,
  optStringArg,
  parseItemRef,
  resolveMarketArg,
  type ToolDeps,
} from "./shared.ts";

export interface MarketArgs {
  region?: unknown;
  realm?: unknown;
  faction?: unknown;
}

export function parsePriceBasisArg(value: unknown): PriceBasis {
  const raw = optStringArg(value, "price_basis");
  if (raw === undefined) return "market";
  const basis = raw.trim().toLowerCase();
  if (!(PRICE_BASES as readonly string[]).includes(basis)) {
    throw new UmbralError(
      "validation",
      `price_basis must be one of ${PRICE_BASES.join(", ")}; got ${JSON.stringify(raw)}.`,
    );
  }
  return basis as PriceBasis;
}

export function parseIntermediatesArg(value: unknown): IntermediatesMode {
  const raw = optStringArg(value, "intermediates");
  if (raw === undefined) return "same";
  const mode = raw.trim().toLowerCase();
  if (mode !== "same" && mode !== "none" && mode !== "any") {
    throw new UmbralError(
      "validation",
      `intermediates must be one of same, none, any; got ${JSON.stringify(raw)}.`,
    );
  }
  return mode;
}

export function parseProfessionArg(value: unknown): string | undefined {
  const raw = optStringArg(value, "profession");
  if (raw === undefined) return undefined;
  const profession = raw.trim().toLowerCase();
  if (!(PROFESSIONS as readonly string[]).includes(profession)) {
    throw new UmbralError(
      "validation",
      `profession must be one of ${PROFESSIONS.join(", ")}; got ${JSON.stringify(raw)}.`,
    );
  }
  return profession;
}

/** Resolves an item argument (id or exact name) against listed house rows. */
export function resolveHouseItemId(input: unknown, rows: readonly HouseItemRow[]): number {
  const ref = parseItemRef(input);
  if (ref.kind === "id") return ref.id;
  return resolveItem(ref.name, rows).id;
}

export function parseOverridesArg(
  raw: unknown,
  rows: readonly HouseItemRow[],
): Map<number, number> {
  const overrides = new Map<number, number>();
  if (raw === undefined || raw === null) return overrides;
  if (!Array.isArray(raw)) {
    throw new UmbralError(
      "validation",
      "price_overrides must be an array of {item, price} entries.",
    );
  }
  raw.forEach((entry, i) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new UmbralError(
        "validation",
        `price_overrides[${i}] must be an object with item and price.`,
      );
    }
    const record = entry as Record<string, unknown>;
    const unknownKeys = Object.keys(record).filter((key) => key !== "item" && key !== "price");
    if (unknownKeys.length > 0) {
      throw new UmbralError(
        "validation",
        `Unknown argument${unknownKeys.length === 1 ? "" : "s"} ${unknownKeys.map((key) => JSON.stringify(`price_overrides[${i}].${key}`)).join(", ")}; accepted arguments for price_overrides[] entries are: item, price.`,
      );
    }
    const price = intArg(record.price, `price_overrides[${i}].price`, { min: 0 });
    if (price === undefined) {
      throw new UmbralError(
        "validation",
        `price_overrides[${i}].price is required and must be a non-negative integer copper amount.`,
      );
    }
    const itemId = resolveHouseItemId(record.item, rows);
    if (overrides.has(itemId)) {
      throw new UmbralError(
        "validation",
        `price_overrides gives item ${itemId} more than once; give each item at most one override price.`,
      );
    }
    overrides.set(itemId, price);
  });
  return overrides;
}

export function parseMinSoldPerDayArg(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_MIN_SOLD_PER_DAY;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new UmbralError(
      "validation",
      `min_sold_per_day must be a non-negative number; got ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

export function parseMinListedDaysArg(value: unknown): number {
  return intArg(value, "min_listed_days", { min: 0, max: 14 }) ?? DEFAULT_MIN_LISTED_DAYS;
}

export interface RequestedItem {
  itemId: number;
  quantity: number;
}

export const MAX_REQUESTED_ITEMS = 200;

/**
 * Parses a requested-items list (`[{item, quantity?}]`, 1-200 entries):
 * every item resolves inside the house, duplicate ids combine their
 * quantities in first-seen order.
 */
export function parseRequestedItems(raw: unknown, rows: readonly HouseItemRow[]): RequestedItem[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new UmbralError(
      "validation",
      `items is required and must be a non-empty array of {item, quantity} entries (maximum ${MAX_REQUESTED_ITEMS}).`,
    );
  }
  if (raw.length > MAX_REQUESTED_ITEMS) {
    throw new UmbralError(
      "validation",
      `items must contain at most ${MAX_REQUESTED_ITEMS} entries (maximum ${MAX_REQUESTED_ITEMS}); got ${raw.length}.`,
    );
  }
  const aggregated = new Map<number, number>();
  raw.forEach((entry, i) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new UmbralError(
        "validation",
        `items[${i}] must be an object with item and optional quantity.`,
      );
    }
    const record = entry as Record<string, unknown>;
    const unknownKeys = Object.keys(record).filter((key) => key !== "item" && key !== "quantity");
    if (unknownKeys.length > 0) {
      throw new UmbralError(
        "validation",
        `Unknown argument${unknownKeys.length === 1 ? "" : "s"} ${unknownKeys.map((key) => JSON.stringify(`items[${i}].${key}`)).join(", ")}; accepted arguments for items[] entries are: item, quantity.`,
      );
    }
    const itemId = resolveHouseItemId(record.item, rows);
    const quantity = intArg(record.quantity, `items[${i}].quantity`, { min: 1 }) ?? 1;
    aggregated.set(itemId, (aggregated.get(itemId) ?? 0) + quantity);
  });
  return [...aggregated.entries()].map(([itemId, quantity]) => ({ itemId, quantity }));
}

export interface AnalysisSnapshots {
  market: SelectedMarket;
  ctx: CostContext;
  itemsView: HouseItemsView;
  recipesView?: RecipesView;
  historyView?: HouseHistoryView;
  nameById: ReadonlyMap<number, string>;
}

export function buildNameById(rows: readonly HouseItemRow[]): Map<number, string> {
  const names = new Map<number, string>();
  for (const row of rows) {
    if (!names.has(row.id)) names.set(row.id, row.name);
  }
  for (const entry of VENDOR_ENTRIES) {
    if (!names.has(entry.itemId)) names.set(entry.itemId, entry.name);
  }
  return names;
}

/**
 * Fetches the snapshots an analysis tool needs and builds its engine
 * context. Overrides resolve against the house rows, so item names in
 * overrides follow the same exact-name rules as every other argument.
 */
export async function buildAnalysisSnapshots(
  deps: ToolDeps,
  marketArgs: MarketArgs,
  options: {
    priceBasis: PriceBasis;
    intermediates: IntermediatesMode;
    overridesRaw: unknown;
    needsHistory?: boolean;
    needsRecipes?: boolean;
  },
): Promise<AnalysisSnapshots> {
  const market = await resolveMarketArg(deps, marketArgs);
  const itemsView = await deps.store.getHouseItems(market);
  const recipesView = options.needsRecipes === false ? undefined : await deps.store.getRecipes();
  const historyView = options.needsHistory ? await deps.store.getHouseHistory(market) : undefined;
  const overrides = parseOverridesArg(options.overridesRaw, itemsView.items.rows);
  const ctx = buildCostContext({
    rows: itemsView.items.rows,
    recipes: recipesView ? recipesView.recipes.recipes : [],
    priceBasis: options.priceBasis,
    intermediates: options.intermediates,
    overrides,
  });
  return {
    market,
    ctx,
    itemsView,
    recipesView,
    historyView,
    nameById: buildNameById(itemsView.items.rows),
  };
}

/**
 * Oldest publish time among the snapshots a result mixes (listings
 * and, when fetched, history): results mixing snapshots must report
 * the oldest time — and the stale flag computed from it — never the
 * fresher listings time alone.
 */
export function oldestPublishedAtUnixSec(
  times: readonly (number | null | undefined)[],
): number | null {
  const present = times.filter((t): t is number => t !== null && t !== undefined);
  return present.length === 0 ? null : Math.min(...present);
}

/** Result meta for a house-scoped analysis result (oldest mixed publish time). */
export function analysisMeta(
  deps: ToolDeps,
  snapshots: AnalysisSnapshots,
): Record<string, unknown> {
  return metaFor(deps, {
    market: marketSummaryOf(snapshots.market),
    publishedAtUnixSec: oldestPublishedAtUnixSec([
      snapshots.itemsView.publishedAtUnixSec,
      snapshots.historyView?.publishedAtUnixSec,
    ]),
  });
}

export function basisFields(market: SelectedMarket, basis: PriceBasis): Record<string, unknown> {
  return {
    price_basis: basis,
    auction_cut_percent: auctionCutPercent(market.faction),
  };
}

export function cooldownFields(
  itemId: number,
  spellId?: number,
  recipesForItem?: readonly Recipe[],
): Record<string, unknown> {
  let entry: ReturnType<typeof cooldownForSpell>;
  if (spellId !== undefined) {
    entry = cooldownForSpell(spellId);
  } else if (recipesForItem !== undefined) {
    // Item-level mark (bought material lines): only when EVERY recipe
    // making this item has a cooldown.
    entry =
      recipesForItem.length > 0 && recipesForItem.every((r) => cooldownForSpell(r.spell))
        ? cooldownForProduct(itemId)
        : undefined;
  } else {
    entry = cooldownForProduct(itemId);
  }
  if (!entry) return {};
  return {
    cooldown_minutes: entry.cooldownMinutes,
    cooldown_hours: Math.round((entry.cooldownMinutes / 60) * 100) / 100,
    cooldown_group: entry.group,
  };
}

/**
 * Money pair that also renders negative amounts (profit can be below
 * zero): the text is "-" plus the absolute copper text. Non-negative
 * values delegate to the shared `moneyPair`, so pairs always satisfy
 * `text === formatCopper(value)` there.
 */
export function signedMoneyPair(
  name: string,
  value: number | null,
): Record<string, number | string | null> {
  if (value === null) return { [name]: null, [`${name}_text`]: null };
  if (!Number.isSafeInteger(value)) {
    throw new UmbralError("validation", `Computed ${name} is out of range; got ${String(value)}.`);
  }
  if (value >= 0) return moneyPair(name, value);
  return { [name]: value, [`${name}_text`]: `-${formatCopper(-value)}` };
}

export function wireRecipeRef(recipe: {
  recipeId: number | null;
  spell: number;
  name: string;
  profession: string;
  quantity?: number | null;
  yieldQuantity?: number | null;
}): Record<string, unknown> {
  return {
    recipe_id: recipe.recipeId,
    spell: recipe.spell,
    name: recipe.name,
    profession: recipe.profession,
    quantity: recipe.quantity ?? recipe.yieldQuantity ?? null,
  };
}

/**
 * Total bought (`source: "buy"`) quantity per item across a whole
 * cost tree or leaf list, so `quantity_exceeds_listed` can compare
 * the total demand against the listed quantity: two branches buying
 * 6 each warn on both lines when only 10 are listed.
 */
export function boughtTotalsByItem(lines: readonly CostLine[]): Map<number, number> {
  const totals = new Map<number, number>();
  const visit = (line: CostLine): void => {
    if (line.source === "buy") {
      totals.set(line.itemId, (totals.get(line.itemId) ?? 0) + line.quantity);
    }
    for (const child of line.materials ?? []) visit(child);
  };
  for (const line of lines) visit(line);
  return totals;
}

export function wireCostLine(
  line: CostLine,
  nameById: ReadonlyMap<number, string>,
  recipesByProduct?: ReadonlyMap<number, readonly Recipe[]>,
  boughtTotals?: ReadonlyMap<number, number>,
): Record<string, unknown> {
  // Cooldown marks follow the recipe: a craft line is marked only
  // when its own spell has a cooldown (Smelt Gold stays unmarked
  // beside Transmute: Iron to Gold). A bought/material line carries
  // the item-level mark only when EVERY recipe making the item has
  // a cooldown (Gold Bar/Truesilver bought lines stay unmarked;
  // Mooncloth, whose only recipe is a cooldown, is marked).
  const cooldown =
    line.source === "craft" && line.recipe
      ? cooldownFields(line.itemId, line.recipe.spell)
      : cooldownFields(line.itemId, undefined, recipesByProduct?.get(line.itemId) ?? []);
  const base: Record<string, unknown> = {
    id: line.itemId,
    url: itemUrl(line.itemId),
    name: nameById.get(line.itemId) ?? null,
    quantity: line.quantity,
    source: line.source,
    ...cooldown,
  };
  if (line.source === "craft" && line.recipe && line.materials) {
    return {
      ...base,
      ...(line.shared ? { shared: true } : {}),
      crafts: line.crafts,
      produced_quantity: line.producedQuantity,
      leftover_quantity: line.leftoverQuantity,
      recipe: wireRecipeRef(line.recipe),
      ...moneyPair("cost", line.costCopper),
      materials: line.materials.map((child) =>
        wireCostLine(child, nameById, recipesByProduct, boughtTotals),
      ),
    };
  }
  if (line.source === "unknown") {
    return {
      ...base,
      ...moneyPair("cost", null),
      reason: line.reason ?? "no_price",
    };
  }
  const warnings: string[] = [];
  const totalBought = boughtTotals?.get(line.itemId) ?? line.quantity;
  if (
    line.source === "buy" &&
    line.listedQuantity !== undefined &&
    totalBought > line.listedQuantity
  ) {
    warnings.push("quantity_exceeds_listed");
  }
  return {
    ...base,
    ...moneyPair("unit_price", line.unitPriceCopper),
    ...moneyPair("cost", line.costCopper),
    ...(line.listedQuantity !== undefined ? { listed_quantity: line.listedQuantity } : {}),
    ...(line.bundleSize !== undefined
      ? {
          ...moneyPair("bundle_price", line.bundlePriceCopper ?? null),
          bundle_size: line.bundleSize,
          ...(line.buyQuantity !== undefined ? { buy_quantity: line.buyQuantity } : {}),
          ...moneyPair("checkout_cost", line.checkoutCostCopper ?? null),
          estimated_prorated: line.estimatedProrated ?? false,
        }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export interface SectionPageInfo {
  limit: number;
  offset: number;
  total: number;
  returned: number;
  has_more: boolean;
  next_offset: number | null;
  truncated: boolean;
}

/**
 * Uniform section paging: choose the largest page size k <= limit such
 * that every section's [offset, offset+k) slice fits the shared
 * 60,000-character cap together. All sections share k and one identical
 * next_offset, so walking pages with that offset visits each row once.
 */
export function fitUniformSections<T>(
  sections: ReadonlyArray<readonly T[]>,
  offset: number,
  limit: number,
  build: (slices: T[][], infos: SectionPageInfo[]) => Record<string, unknown>,
): Record<string, unknown> {
  const sliceAt = (rows: readonly T[], k: number): T[] => rows.slice(offset, offset + k);
  function infosFor(k: number): SectionPageInfo[] {
    const anyHasMore = sections.some((rows) => offset + sliceAt(rows, k).length < rows.length);
    const nextOffset = anyHasMore ? offset + k : null;
    return sections.map((rows) => {
      const returned = sliceAt(rows, k).length;
      return {
        limit,
        offset,
        total: rows.length,
        returned,
        has_more: offset + returned < rows.length,
        next_offset: nextOffset,
        truncated: returned < sliceAt(rows, limit).length,
      };
    });
  }
  const fits = (k: number): boolean =>
    JSON.stringify(
      build(
        sections.map((rows) => sliceAt(rows, k)),
        infosFor(k),
      ),
    ).length <= MAX_PAYLOAD_CHARS;
  let lo = 0;
  let hi = limit;
  let best = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return build(
    sections.map((rows) => sliceAt(rows, best)),
    infosFor(best),
  );
}
