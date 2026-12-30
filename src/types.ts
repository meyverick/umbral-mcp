// Typed contracts for Umbral Market responses and for the market this
// server resolves. Field shapes follow https://umbralmarket.com/forever/openapi.json
// and developers.txt (checked 2026-12-29, including one live /houses answer).

export const REGIONS = ["eu", "us"] as const;
export type Region = (typeof REGIONS)[number];

export const FACTIONS = ["alliance", "horde", "neutral"] as const;
export type Faction = (typeof FACTIONS)[number];

/** Realm words a caller may pass; `pve` is the site alias for the `normal` slug. */
export const REALM_ARGS = ["normal", "pve", "pvp", "rp", "rppvp"] as const;
export type RealmArg = (typeof REALM_ARGS)[number];

/** Canonical realm slugs used by /houses (`ruleset`). */
export const REALM_SLUGS = ["normal", "pvp", "rp", "rppvp"] as const;
export type RealmSlug = (typeof REALM_SLUGS)[number];

export function canonicalRealmSlug(arg: RealmArg): RealmSlug {
  return arg === "pve" ? "normal" : arg;
}

/** A market fully resolved to one auction house. */
export interface SelectedMarket {
  region: Region;
  /** Canonical slug from /houses (`normal` for the `pve` alias). */
  realm: RealmSlug;
  faction: Faction;
  houseId: number;
  /** Umbral set letter ("A".."E") from /houses. */
  set: string;
  label: string;
  /** Blizzard publish time (unix seconds) for this set, when /houses reported one. */
  publishedAtUnixSec?: number;
}

/** The market named in result metadata; house fields appear once resolved. */
export interface MarketSummary {
  region: Region;
  realm: RealmSlug;
  faction: Faction;
  house_id?: number;
  set?: string;
}

// ---------------------------------------------------------------------------
// /houses

export interface HouseSet {
  set: string;
  /** Realm slug (`normal`, `pvp`, `rp`, `rppvp`), or null for the reserved set. */
  ruleset: string | null;
  label: string;
  empty: boolean;
  houses: Readonly<Record<Faction, number | null>>;
  /** Auctions per faction house in the last scan, when reported. */
  listings?: Readonly<Record<Faction, number>>;
  /** Distinct items per faction house in the last scan, when reported. */
  nItems?: Readonly<Record<Faction, number>>;
  /** Per-set Blizzard publish time (unix seconds), when reported. */
  updatedUnixSec?: number;
}

export interface HousesResponse {
  region?: Region;
  defaultSet?: string;
  /** Blizzard publish time (unix seconds) of the whole answer. */
  updatedUnixSec: number;
  /** Umbral read time (unix seconds), when reported. */
  scannedUnixSec?: number;
  sets: readonly HouseSet[];
}

// ---------------------------------------------------------------------------
// /items (one whole house)

export interface HouseItemRow {
  id: number;
  bkey: string;
  sfx: string;
  name: string;
  /** English name when a localized answer also carries one. */
  nameEn?: string;
  /** Quality 0-7. */
  quality: number;
  icon?: string | null;
  itemClass: number;
  itemSubclass: number;
  itemLevel: number;
  requiredLevel: number;
  /** Lowest buyout, copper per unit, or null when no price is listed. */
  minPriceCopper: number | null;
  /** Market value (cheapest 15% of units), copper per unit, or null. */
  marketValueCopper: number | null;
  medianCopper: number | null;
  quantity: number;
  auctions: number;
  change24Percent?: number | null;
  inventory?: string | number | null;
  /** TSM region-wide sales values (per item id), when reported. */
  soldPerDay?: number | null;
  saleRate?: number | null;
  avgSaleCopper?: number | null;
}

export interface HouseItemsSnapshot {
  /** Column names of the compact rows, as reported upstream. */
  fields: readonly string[];
  /** Every row, variants kept separate and in upstream order. */
  rows: readonly HouseItemRow[];
  /** Variants grouped by item id, upstream order preserved. */
  byId: ReadonlyMap<number, readonly HouseItemRow[]>;
  /** Publish time (unix seconds) from the response `ts` when carried. */
  updatedUnixSec?: number;
}

// ---------------------------------------------------------------------------
// /history (daily values for a whole house)

export interface HouseDayValue {
  minPriceCopper: number | null;
  marketValueCopper: number | null;
  medianCopper: number | null;
  quantity: number | null;
}

export interface HouseHistorySnapshot {
  /** Days covered, unix seconds of 00:00 UTC, oldest first. */
  days: readonly number[];
  fields: readonly string[];
  /** Item id -> one entry per day (null = no listings that day). No variants. */
  byItemId: ReadonlyMap<number, ReadonlyArray<HouseDayValue | null>>;
  /** Publish time (unix seconds) from the response `ts` when carried. */
  updatedUnixSec?: number;
}

// ---------------------------------------------------------------------------
// /item/{id} and per-item history

export interface ItemDetail {
  id: number;
  name: string;
  quality: number;
  itemLevel: number;
  requiredLevel: number;
  itemClass: number;
  itemSubclass: number;
  inventory?: string | number | null;
  icon?: string | null;
}

export interface ItemPriceRow {
  set: string;
  label: string;
  faction: Faction;
  houseId: number;
  bkey: string;
  sfx: string;
  publishedUnixSec: number;
  scannedUnixSec?: number;
  minPriceCopper: number | null;
  marketValueCopper: number | null;
  medianCopper: number | null;
  quantity: number;
  auctions: number;
}

export interface ItemTsm {
  soldPerDay?: number | null;
  saleRate?: number | null;
  avgSaleCopper?: number | null;
  marketCopper?: number | null;
  historicalCopper?: number | null;
  publishedUnixSec?: number | null;
}

export interface ItemResponse {
  item: ItemDetail;
  prices: readonly ItemPriceRow[];
  /** TSM sales block, or null when upstream has none. */
  tsm: ItemTsm | null;
}

export interface ItemHistoryPoint {
  tsUnixSec: number;
  minPriceCopper: number | null;
  marketValueCopper: number | null;
  medianCopper: number | null;
  quantity: number | null;
}

export interface ItemHistoryResponse {
  resolution: "1h" | "1d";
  points: readonly ItemHistoryPoint[];
}

// ---------------------------------------------------------------------------
// /recipes

export interface Recipe {
  /** Blizzard recipe id, or null when upstream has none. */
  recipeId: number | null;
  spell: number;
  name: string;
  profession: string;
  /** Item id it makes, or null for recipes that make no item (enchants). */
  productId: number | null;
  /** How many per craft; null exactly on no-item recipes (enchants, Basic Campfire). */
  quantity: number | null;
  reagents: ReadonlyArray<readonly [itemId: number, quantity: number]>;
  /** Item ids of the recipe items that teach it ([] = learned from a trainer). */
  taughtBy: readonly number[];
  skill: number | null;
  yellow: number | null;
  grey: number | null;
}

export interface RecipesSnapshot {
  recipes: readonly Recipe[];
  /** Profession key -> display name, for the professions present. */
  professions: Readonly<Record<string, string>>;
}

// ---------------------------------------------------------------------------
// /search and /item/{id}/tooltip

export interface SearchItem {
  id: number;
  name: string;
  quality: number;
  url?: string;
}

export interface SearchResponse {
  query: string;
  items: readonly SearchItem[];
}

export interface TooltipLine {
  /** Line text, or null on kinds that carry none (e.g. `{"k":"hr"}` separators). */
  text: string | null;
  color?: string;
  rightText?: string;
  kind?: string;
  /** Undocumented upstream `m`: integer copper on money lines (e.g. Sell Price). */
  amountCopper?: number;
}

export interface TooltipPrice {
  minPriceCopper: number | null;
  marketValueCopper: number | null;
  quantity: number;
  publishedUnixSec: number;
}

export interface TooltipResponse {
  name: string;
  quality: number;
  icon?: string | null;
  lines: readonly TooltipLine[];
  notes: readonly string[];
  price?: TooltipPrice | null;
}
