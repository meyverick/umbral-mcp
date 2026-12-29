// In-memory snapshot store (design D4): nothing is written to disk.
// /houses is consulted at most every 5 minutes; a house's listings and
// history are refetched only when that house's publication token moved
// (its set's `updated`, falling back explicitly to the regional value);
// recipes are reused for 24 hours; at most four house snapshots are
// held (LRU). Listings and history for one house merge atomically
// across concurrent fetches, keep their own publish times, and a late
// fetch from an older publication never replaces a newer entry. A
// failed refresh throws - stale data is never served as fresh, and a
// publish time is never confused with fetch time.

import { UmbralError } from "./errors.ts";
import {
  parseHouseHistoryResponse,
  parseHouseItemsResponse,
  parseHousesResponse,
  parseItemHistoryResponse,
  parseItemResponse,
  parseRecipesResponse,
  parseTooltipResponse,
} from "./parse.ts";
import type {
  HouseHistorySnapshot,
  HouseItemsSnapshot,
  HouseSet,
  HousesResponse,
  ItemHistoryResponse,
  ItemResponse,
  RecipesSnapshot,
  Region,
  SelectedMarket,
  TooltipResponse,
} from "./types.ts";
import type { UpstreamLike } from "./upstream.ts";

export const HOUSES_CHECK_INTERVAL_MS = 5 * 60 * 1000;
/** A failed /houses check is retained this long before a fresh check may run. */
export const HOUSES_FAILURE_RETRY_MS = 30 * 1000;
/** Cap for a Retry-After-derived failure retention. */
export const HOUSES_FAILURE_MAX_RETRY_MS = 5 * 60 * 1000;

/** Retention for a failed /houses check: 30 s, or the Retry-After when longer, capped at 5 min. */
export function housesFailureRetentionMs(error: unknown): number {
  const retryAfterMs = error instanceof UmbralError ? error.retryAfterMs : undefined;
  return Math.min(
    Math.max(HOUSES_FAILURE_RETRY_MS, retryAfterMs ?? 0),
    HOUSES_FAILURE_MAX_RETRY_MS,
  );
}
export const RECIPES_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_HOUSE_SNAPSHOTS = 4;
/** Bound for publish-scoped per-item answers (item, its history, tooltip). */
export const MAX_ITEM_SCOPED_ENTRIES = 512;

export interface StoreOptions {
  client: UpstreamLike;
  now?: () => number;
  maxHouses?: number;
  housesCheckIntervalMs?: number;
  recipesTtlMs?: number;
}

export interface HousesSnapshot {
  region: Region;
  data: HousesResponse;
  checkedAtMs: number;
  updatedUnixSec: number;
  /** Monotonic per-region observation number; increments on each fresh check. */
  generation: number;
}

export interface HouseItemsView {
  market: SelectedMarket;
  items: HouseItemsSnapshot;
  /** Applicable publication token: this house's set `updated`, else regional. */
  publicationTokenUnixSec: number;
  /** Alias of the publication token, kept for callers of the first cut. */
  housesUpdatedUnixSec: number;
  /** Blizzard publish time for the listings themselves (unix seconds). */
  publishedAtUnixSec: number;
  fetchedAtMs: number;
}

export interface HouseHistoryView {
  market: SelectedMarket;
  history: HouseHistorySnapshot;
  publicationTokenUnixSec: number;
  housesUpdatedUnixSec: number;
  /** Blizzard publish time for the history itself (unix seconds). */
  publishedAtUnixSec: number;
  fetchedAtMs: number;
}

export interface RecipesView {
  recipes: RecipesSnapshot;
  fetchedAtMs: number;
  expiresAtMs: number;
}

export interface StoreStats {
  house_snapshots: number;
  houses_regions_cached: number;
  item_scoped_entries: number;
  recipes_cached: boolean;
}

interface ItemsDataset {
  snapshot: HouseItemsSnapshot;
  publicationTokenUnixSec: number;
  publishedAtUnixSec: number;
  fetchedAtMs: number;
}

interface HistoryDataset {
  snapshot: HouseHistorySnapshot;
  publicationTokenUnixSec: number;
  publishedAtUnixSec: number;
  fetchedAtMs: number;
}

interface HouseEntry {
  market: SelectedMarket;
  items?: ItemsDataset;
  history?: HistoryDataset;
}

interface ItemScopedEntry {
  region: Region;
  /** Set letter for house-scoped entries; absent for the region-wide item. */
  set?: string;
  /** Validity token: the set publication token, or every set's tokens joined. */
  token: string;
  /** Houses observation generation when this entry was fetched. */
  generation: number;
  value: ItemResponse | ItemHistoryResponse | TooltipResponse;
}

interface HousesFailure {
  error: unknown;
  failedAtMs: number;
  retentionMs: number;
}

function positiveIntOption(name: string, value: number | undefined, fallback: number): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new UmbralError(
      "validation",
      `${name} must be a positive integer; got ${String(value)}.`,
    );
  }
  return resolved;
}

/**
 * Publication token for one set: its own `updated` when /houses reports
 * one, otherwise explicitly the regional `updated` fallback.
 */
function publicationTokenForSet(set: HouseSet, houses: HousesResponse): number {
  return set.updatedUnixSec ?? houses.updatedUnixSec;
}

export class SnapshotStore {
  private readonly client: UpstreamLike;
  private readonly now: () => number;
  private readonly maxHouses: number;
  private readonly housesCheckIntervalMs: number;
  private readonly recipesTtlMs: number;

  private readonly housesByRegion = new Map<Region, HousesSnapshot>();
  private readonly housesInFlight = new Map<Region, Promise<HousesSnapshot>>();
  private readonly housesFailures = new Map<Region, HousesFailure>();
  private readonly houseEntries = new Map<string, HouseEntry>();
  private readonly houseInFlight = new Map<string, Promise<HouseEntry>>();
  private readonly itemScoped = new Map<string, ItemScopedEntry>();
  private recipesCache: RecipesView | undefined;
  private recipesInFlight: Promise<RecipesView> | undefined;

  constructor(options: StoreOptions) {
    this.client = options.client;
    this.now = options.now ?? (() => Date.now());
    this.maxHouses = positiveIntOption("maxHouses", options.maxHouses, MAX_HOUSE_SNAPSHOTS);
    this.housesCheckIntervalMs = positiveIntOption(
      "housesCheckIntervalMs",
      options.housesCheckIntervalMs,
      HOUSES_CHECK_INTERVAL_MS,
    );
    this.recipesTtlMs = positiveIntOption("recipesTtlMs", options.recipesTtlMs, RECIPES_TTL_MS);
  }

  stats(): StoreStats {
    return {
      house_snapshots: this.houseEntries.size,
      houses_regions_cached: this.housesByRegion.size,
      item_scoped_entries: this.itemScoped.size,
      recipes_cached: this.recipesCache !== undefined,
    };
  }

  /**
   * /houses for a region, rechecked at most once per check interval.
   * A failed check is retained for 30 s only (or the Retry-After when
   * longer, capped at 5 min): immediate calls rethrow it without a
   * new logical request (and never serve the older snapshot as
   * fresh); after that a fresh check can recover. Successful checks
   * stay cached for the full check interval.
   */
  async getHouses(region: Region): Promise<HousesSnapshot> {
    const cached = this.housesByRegion.get(region);
    if (cached && this.now() - cached.checkedAtMs < this.housesCheckIntervalMs) {
      return cached;
    }
    const pending = this.housesInFlight.get(region);
    if (pending) return pending;
    const failure = this.housesFailures.get(region);
    if (failure && this.now() - failure.failedAtMs < failure.retentionMs) {
      throw failure.error;
    }

    const promise = (async (): Promise<HousesSnapshot> => {
      try {
        const raw = await this.client.getJson("/api/forever/v1/houses", { region });
        const data = parseHousesResponse(raw);
        const snapshot: HousesSnapshot = {
          region,
          data,
          checkedAtMs: this.now(),
          updatedUnixSec: data.updatedUnixSec,
          generation: (this.housesByRegion.get(region)?.generation ?? 0) + 1,
        };
        this.housesByRegion.set(region, snapshot);
        this.housesFailures.delete(region);
        return snapshot;
      } catch (err) {
        this.housesFailures.set(region, {
          error: err,
          failedAtMs: this.now(),
          retentionMs: housesFailureRetentionMs(err),
        });
        throw err;
      }
    })();
    this.housesInFlight.set(region, promise);
    try {
      return await promise;
    } finally {
      if (this.housesInFlight.get(region) === promise) {
        this.housesInFlight.delete(region);
      }
    }
  }

  /** Current listings snapshot for one resolved house. */
  async getHouseItems(market: SelectedMarket): Promise<HouseItemsView> {
    const houses = await this.getHouses(market.region);
    const set = this.houseSetForMarket(houses.data, market);
    const token = publicationTokenForSet(set, houses.data);
    const key = this.houseKey(market);
    const existing = this.houseEntries.get(key);
    if (existing?.items?.publicationTokenUnixSec === token) {
      this.touchHouse(key, existing);
      return this.itemsView(existing);
    }

    const flightKey = `${key}:items:${token}`;
    let promise = this.houseInFlight.get(flightKey);
    if (!promise) {
      promise = (async (): Promise<HouseEntry> => {
        const raw = await this.client.getJson("/api/forever/v1/items", {
          region: market.region,
          set: market.set,
          faction: market.faction,
        });
        const items = parseHouseItemsResponse(raw);
        const dataset: ItemsDataset = {
          snapshot: items,
          publicationTokenUnixSec: token,
          publishedAtUnixSec: items.updatedUnixSec ?? token,
          fetchedAtMs: this.now(),
        };
        return this.mergeItemsDataset(key, market, dataset);
      })();
      this.houseInFlight.set(flightKey, promise);
    }
    try {
      return this.itemsView(await promise);
    } finally {
      if (this.houseInFlight.get(flightKey) === promise) {
        this.houseInFlight.delete(flightKey);
      }
    }
  }

  /** Daily history snapshot for one resolved house. */
  async getHouseHistory(market: SelectedMarket): Promise<HouseHistoryView> {
    const houses = await this.getHouses(market.region);
    const set = this.houseSetForMarket(houses.data, market);
    const token = publicationTokenForSet(set, houses.data);
    const key = this.houseKey(market);
    const existing = this.houseEntries.get(key);
    if (existing?.history?.publicationTokenUnixSec === token) {
      this.touchHouse(key, existing);
      return this.historyView(existing);
    }

    const flightKey = `${key}:history:${token}`;
    let promise = this.houseInFlight.get(flightKey);
    if (!promise) {
      promise = (async (): Promise<HouseEntry> => {
        const raw = await this.client.getJson("/api/forever/v1/history", {
          region: market.region,
          house: market.houseId,
        });
        const history = parseHouseHistoryResponse(raw);
        const dataset: HistoryDataset = {
          snapshot: history,
          publicationTokenUnixSec: token,
          publishedAtUnixSec: history.updatedUnixSec ?? token,
          fetchedAtMs: this.now(),
        };
        return this.mergeHistoryDataset(key, market, dataset);
      })();
      this.houseInFlight.set(flightKey, promise);
    }
    try {
      return this.historyView(await promise);
    } finally {
      if (this.houseInFlight.get(flightKey) === promise) {
        this.houseInFlight.delete(flightKey);
      }
    }
  }

  /** All profession recipes, reused for 24 hours from fetch time. */
  async getRecipes(): Promise<RecipesView> {
    if (this.recipesCache && this.now() < this.recipesCache.expiresAtMs) {
      return this.recipesCache;
    }
    if (this.recipesInFlight) return this.recipesInFlight;

    const promise = (async (): Promise<RecipesView> => {
      const raw = await this.client.getJson("/api/forever/v1/recipes", {});
      const recipes = parseRecipesResponse(raw);
      const fetchedAtMs = this.now();
      const view: RecipesView = {
        recipes,
        fetchedAtMs,
        expiresAtMs: fetchedAtMs + this.recipesTtlMs,
      };
      this.recipesCache = view;
      return view;
    })();
    this.recipesInFlight = promise;
    try {
      return await promise;
    } finally {
      if (this.recipesInFlight === promise) {
        this.recipesInFlight = undefined;
      }
    }
  }

  /**
   * One item in every house of a region. The answer spans all houses, so
   * its token joins every set's publication token: any republication in
   * the region refreshes it, and only then.
   */
  async getItem(region: Region, id: number): Promise<ItemResponse> {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new UmbralError("validation", `Item id must be a positive integer; got ${String(id)}.`);
    }
    const houses = await this.getHouses(region);
    const token = this.regionalToken(houses);
    const key = `item:${region}:${id}`;
    const cached = this.itemScoped.get(key);
    if (cached && cached.token === token) {
      this.touchItemScoped(key, cached);
      return cached.value as ItemResponse;
    }
    const raw = await this.client.getJson(`/api/forever/v1/item/${id}`, { region });
    const value = parseItemResponse(raw);
    return this.putItemScoped(key, region, undefined, token, houses.generation, value)
      .value as ItemResponse;
  }

  /** One item's history in one house, scoped to the publish time. */
  async getItemHistory(
    market: SelectedMarket,
    id: number,
    period: "24h" | "7d" | "30d" | "all",
    bkey?: string,
  ): Promise<ItemHistoryResponse> {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new UmbralError("validation", `Item id must be a positive integer; got ${String(id)}.`);
    }
    const houses = await this.getHouses(market.region);
    const token = String(this.setTokenForMarket(houses, market));
    const key = `item-history:${market.region}:${market.houseId}:${id}:${period}:${bkey ?? ""}`;
    const cached = this.itemScoped.get(key);
    if (cached && cached.token === token) {
      this.touchItemScoped(key, cached);
      return cached.value as ItemHistoryResponse;
    }
    const raw = await this.client.getJson(`/api/forever/v1/history/${id}`, {
      region: market.region,
      house: market.houseId,
      period,
      ...(bkey !== undefined ? { bkey } : {}),
    });
    const value = parseItemHistoryResponse(raw);
    return this.putItemScoped(key, market.region, market.set, token, houses.generation, value)
      .value as ItemHistoryResponse;
  }

  /** One item's tooltip (with the house price), scoped to the publish time. */
  async getTooltip(market: SelectedMarket, id: number): Promise<TooltipResponse> {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new UmbralError("validation", `Item id must be a positive integer; got ${String(id)}.`);
    }
    const houses = await this.getHouses(market.region);
    const token = String(this.setTokenForMarket(houses, market));
    const key = `tooltip:${market.region}:${market.houseId}:${id}`;
    const cached = this.itemScoped.get(key);
    if (cached && cached.token === token) {
      this.touchItemScoped(key, cached);
      return cached.value as TooltipResponse;
    }
    const raw = await this.client.getJson(`/api/forever/v1/item/${id}/tooltip`, {
      region: market.region,
      house: market.houseId,
    });
    const value = parseTooltipResponse(raw);
    return this.putItemScoped(key, market.region, market.set, token, houses.generation, value)
      .value as TooltipResponse;
  }

  /** Publication token for one market's set, validated against /houses as for bulk data. */
  private setTokenForMarket(houses: HousesSnapshot, market: SelectedMarket): number {
    return publicationTokenForSet(this.houseSetForMarket(houses.data, market), houses.data);
  }

  /** Composite region token: every set's publication token, so any republication moves it. */
  private regionalToken(houses: HousesSnapshot): string {
    return houses.data.sets
      .map((set) => `${set.set}:${publicationTokenForSet(set, houses.data)}`)
      .sort()
      .join(",");
  }

  private touchItemScoped(key: string, entry: ItemScopedEntry): void {
    this.itemScoped.delete(key);
    this.itemScoped.set(key, entry);
  }

  private putItemScoped(
    key: string,
    region: Region,
    set: string | undefined,
    token: string,
    generation: number,
    value: ItemScopedEntry["value"],
  ): ItemScopedEntry {
    // A late fetch observed under an older houses generation never
    // replaces a newer entry for the same key. Other keys are left
    // alone: each validates by its own set/regional token on next use,
    // so one set's republication never evicts another set's hits.
    const current = this.itemScoped.get(key);
    if (current && current.generation >= generation) {
      return current;
    }
    const stored: ItemScopedEntry = { region, token, generation, value };
    if (set !== undefined) stored.set = set;
    this.itemScoped.delete(key);
    this.itemScoped.set(key, stored);
    while (this.itemScoped.size > MAX_ITEM_SCOPED_ENTRIES) {
      const oldest = this.itemScoped.keys().next().value;
      if (oldest === undefined) break;
      this.itemScoped.delete(oldest);
    }
    return stored;
  }

  private houseKey(market: SelectedMarket): string {
    return `${market.region}:${market.houseId}`;
  }

  private houseSetForMarket(data: HousesResponse, market: SelectedMarket): HouseSet {
    const set = data.sets.find((candidate) => candidate.set === market.set);
    if (!set) {
      throw new UmbralError(
        "upstream",
        `Umbral Market houses no longer contain set ${market.set} for region ${market.region}.`,
      );
    }
    if (set.houses[market.faction] !== market.houseId) {
      throw new UmbralError(
        "upstream",
        `Umbral Market house ${market.houseId} no longer matches set ${market.set}/${market.faction} in region ${market.region}.`,
      );
    }
    return set;
  }

  /**
   * Merges one listings dataset into the house's current entry without
   * discarding a history dataset fetched alongside it. A write whose
   * token is not newer than the stored one loses (late stale writes).
   */
  private mergeItemsDataset(
    key: string,
    market: SelectedMarket,
    dataset: ItemsDataset,
  ): HouseEntry {
    const current = this.houseEntries.get(key);
    if (
      current?.items &&
      current.items.publicationTokenUnixSec >= dataset.publicationTokenUnixSec
    ) {
      this.touchHouse(key, current);
      return current;
    }
    const next: HouseEntry = current
      ? { ...current, market, items: dataset }
      : { market, items: dataset };
    this.putHouse(key, next);
    return next;
  }

  private mergeHistoryDataset(
    key: string,
    market: SelectedMarket,
    dataset: HistoryDataset,
  ): HouseEntry {
    const current = this.houseEntries.get(key);
    if (
      current?.history &&
      current.history.publicationTokenUnixSec >= dataset.publicationTokenUnixSec
    ) {
      this.touchHouse(key, current);
      return current;
    }
    const next: HouseEntry = current
      ? { ...current, market, history: dataset }
      : { market, history: dataset };
    this.putHouse(key, next);
    return next;
  }

  private touchHouse(key: string, entry: HouseEntry): void {
    this.houseEntries.delete(key);
    this.houseEntries.set(key, entry);
  }

  private putHouse(key: string, entry: HouseEntry): void {
    this.houseEntries.delete(key);
    this.houseEntries.set(key, entry);
    while (this.houseEntries.size > this.maxHouses) {
      const oldest = this.houseEntries.keys().next().value;
      if (oldest === undefined) break;
      this.houseEntries.delete(oldest);
    }
  }

  private itemsView(entry: HouseEntry): HouseItemsView {
    const dataset = entry.items;
    if (!dataset) {
      throw new UmbralError(
        "upstream",
        "House snapshot is missing its listings; refusing to guess.",
      );
    }
    return {
      market: entry.market,
      items: dataset.snapshot,
      publicationTokenUnixSec: dataset.publicationTokenUnixSec,
      housesUpdatedUnixSec: dataset.publicationTokenUnixSec,
      publishedAtUnixSec: dataset.publishedAtUnixSec,
      fetchedAtMs: dataset.fetchedAtMs,
    };
  }

  private historyView(entry: HouseEntry): HouseHistoryView {
    const dataset = entry.history;
    if (!dataset) {
      throw new UmbralError(
        "upstream",
        "House snapshot is missing its history; refusing to guess.",
      );
    }
    return {
      market: entry.market,
      history: dataset.snapshot,
      publicationTokenUnixSec: dataset.publicationTokenUnixSec,
      housesUpdatedUnixSec: dataset.publicationTokenUnixSec,
      publishedAtUnixSec: dataset.publishedAtUnixSec,
      fetchedAtMs: dataset.fetchedAtMs,
    };
  }
}
