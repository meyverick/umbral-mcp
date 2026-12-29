// Market selection and item identification (spec: Market selection,
// Item identification). A missing market value is never guessed and no
// upstream request is sent before it is rejected. Realm <-> house
// mapping always goes through /houses, never a hard-coded set letter.

import {
  type Config,
  MARKET_ENV_VARS,
  MARKET_FLAGS,
  type MarketDimension,
  normalizeFaction,
  normalizeRealmArg,
  normalizeRegion,
} from "./config.ts";
import { UmbralError } from "./errors.ts";
import { itemUrl } from "./format.ts";
import type { SnapshotStore } from "./store.ts";
import {
  canonicalRealmSlug,
  FACTIONS,
  type Faction,
  type HouseItemRow,
  type HouseItemsSnapshot,
  type HousesResponse,
  REALM_ARGS,
  REGIONS,
  type RealmSlug,
  type Region,
  type SearchItem,
  type SelectedMarket,
} from "./types.ts";

export interface MarketRequest {
  region?: unknown;
  realm?: unknown;
  faction?: unknown;
}

export interface ResolveMarketDeps {
  config: Config;
  store: Pick<SnapshotStore, "getHouses">;
}

const DIMENSIONS = ["region", "realm", "faction"] as const;

type DimensionValue<D extends MarketDimension> = D extends "region"
  ? Region
  : D extends "realm"
    ? RealmSlug
    : Faction;

function dimensionArg(args: MarketRequest, dimension: MarketDimension) {
  switch (dimension) {
    case "region":
      return args.region;
    case "realm":
      return args.realm;
    case "faction":
      return args.faction;
  }
}

function normalizeDimension<D extends MarketDimension>(
  dimension: D,
  raw: string,
): DimensionValue<D> | undefined {
  switch (dimension) {
    case "region":
      return normalizeRegion(raw) as DimensionValue<D> | undefined;
    case "realm": {
      const arg = normalizeRealmArg(raw);
      return (arg === undefined ? undefined : canonicalRealmSlug(arg)) as
        | DimensionValue<D>
        | undefined;
    }
    case "faction":
      return normalizeFaction(raw) as DimensionValue<D> | undefined;
  }
}

function supportedValues(dimension: MarketDimension): string {
  switch (dimension) {
    case "region":
      return REGIONS.join(", ");
    case "realm":
      return REALM_ARGS.join(", ");
    case "faction":
      return FACTIONS.join(", ");
  }
}

/**
 * Resolves region/realm/faction from arguments (winning) or config into
 * one house via /houses. Missing values fail `market_not_set` and invalid
 * values fail `validation`, both before any upstream request.
 */
export async function resolveMarket(
  args: MarketRequest,
  deps: ResolveMarketDeps,
): Promise<SelectedMarket> {
  const validationIssues: string[] = [];
  const missing: MarketDimension[] = [];
  const resolved: { region?: Region; realm?: RealmSlug; faction?: Faction } = {};

  for (const dimension of DIMENSIONS) {
    const rawArg = dimensionArg(args, dimension);
    const argPresent = rawArg !== undefined && rawArg !== null;
    let value: Region | RealmSlug | Faction | undefined;

    if (argPresent) {
      if (typeof rawArg === "string" && rawArg.trim().length > 0) {
        value = normalizeDimension(dimension, rawArg);
        if (value === undefined) {
          validationIssues.push(
            `${dimension}: unsupported value ${JSON.stringify(rawArg)}; supported values are ${supportedValues(dimension)}.`,
          );
        }
      } else {
        validationIssues.push(
          `${dimension}: expected one of ${supportedValues(dimension)}; got ${typeof rawArg === "string" ? "an empty string" : typeof rawArg}.`,
        );
      }
    } else if (deps.config.market[dimension] !== undefined) {
      value = deps.config.market[dimension];
    } else {
      const issue = deps.config.marketIssues.find((entry) => entry.dimension === dimension);
      if (issue) {
        validationIssues.push(issue.message);
      } else {
        missing.push(dimension);
      }
    }

    if (value !== undefined) {
      if (dimension === "region") resolved.region = value as Region;
      else if (dimension === "realm") resolved.realm = value as RealmSlug;
      else resolved.faction = value as Faction;
    }
  }

  if (validationIssues.length > 0) {
    throw new UmbralError("validation", `Invalid market selection: ${validationIssues.join(" ")}`);
  }
  if (missing.length > 0) {
    const named = missing
      .map((dimension) => `${dimension} (pass ${dimension} or set ${MARKET_ENV_VARS[dimension]})`)
      .join(", ");
    throw new UmbralError(
      "market_not_set",
      `Market not set: ${named}. A market value is never guessed.`,
      {
        hint: `Pass region, realm and faction, or set ${DIMENSIONS.map((d) => MARKET_ENV_VARS[d]).join(", ")}${DIMENSIONS.map((d) => ` / ${MARKET_FLAGS[d]}`).join(", ")} at launch.`,
      },
    );
  }

  const region = resolved.region;
  const realm = resolved.realm;
  const faction = resolved.faction;
  if (region === undefined || realm === undefined || faction === undefined) {
    throw new UmbralError("market_not_set", "Market not set: values are never guessed.");
  }

  const houses = await deps.store.getHouses(region);
  const set = houses.data.sets.find((candidate) => candidate.ruleset === realm);
  if (!set) {
    const available = houses.data.sets
      .filter((candidate) => candidate.ruleset !== null)
      .map((candidate) => `${candidate.ruleset} (${candidate.label})`)
      .join(", ");
    throw new UmbralError(
      "not_found",
      `No ${realm} realm type in the ${region} houses. Available: ${available}.`,
    );
  }
  if (set.empty) {
    throw new UmbralError(
      "not_found",
      `The ${set.label} realm type (set ${set.set}) in ${region} is empty and has no listings.`,
      { hint: `Choose another realm type; available types are listed by umbral_houses.` },
    );
  }
  const houseId = set.houses[faction];
  if (houseId === null || !Number.isSafeInteger(houseId) || houseId < 1) {
    throw new UmbralError(
      "upstream",
      `Umbral Market houses response has no valid ${faction} house id for set ${set.set} (${region}).`,
    );
  }

  const market: SelectedMarket = {
    region,
    realm,
    faction,
    houseId,
    set: set.set,
    label: set.label,
  };
  const publishedAtUnixSec = set.updatedUnixSec ?? houses.updatedUnixSec;
  if (publishedAtUnixSec !== undefined) market.publishedAtUnixSec = publishedAtUnixSec;
  return market;
}

export interface HouseLocation {
  region: Region;
  faction: Faction;
  houseId: number;
  set: string;
  label: string;
  ruleset: string | null;
  empty: boolean;
  publishedAtUnixSec?: number;
}

/** Reverse lookup: which set/faction a house id belongs to in /houses. */
export function findHouseLocation(
  houses: HousesResponse,
  region: Region,
  houseId: number,
): HouseLocation | undefined {
  for (const set of houses.sets) {
    for (const faction of FACTIONS) {
      if (set.houses[faction] === houseId) {
        const location: HouseLocation = {
          region,
          faction,
          houseId,
          set: set.set,
          label: set.label,
          ruleset: set.ruleset,
          empty: set.empty,
        };
        const publishedAtUnixSec = set.updatedUnixSec ?? houses.updatedUnixSec;
        if (publishedAtUnixSec !== undefined) location.publishedAtUnixSec = publishedAtUnixSec;
        return location;
      }
    }
  }
  return undefined;
}

/** Resolves a house id back to its full market, rejecting reserved sets. */
export function marketFromHouseId(
  houses: HousesResponse,
  region: Region,
  houseId: number,
): SelectedMarket {
  const location = findHouseLocation(houses, region, houseId);
  if (!location) {
    throw new UmbralError("not_found", `House ${houseId} does not exist in region ${region}.`, {
      hint: "Use umbral_houses to list the house ids of a region.",
    });
  }
  if (location.ruleset === null || location.empty) {
    throw new UmbralError(
      "not_found",
      `House ${houseId} belongs to the reserved empty set ${location.set} in ${region}.`,
    );
  }
  const realm = location.ruleset as RealmSlug;
  const market: SelectedMarket = {
    region,
    realm,
    faction: location.faction,
    houseId,
    set: location.set,
    label: location.label,
  };
  if (location.publishedAtUnixSec !== undefined) {
    market.publishedAtUnixSec = location.publishedAtUnixSec;
  }
  return market;
}

// ---------------------------------------------------------------------------
// Item identification over listed rows. Variants share an id and name;
// distinct ids are what count for uniqueness.

export interface ItemCandidate {
  id: number;
  name: string;
  quality: number;
  url: string;
}

export interface ResolvedItem {
  kind: "id";
  id: number;
  /** Canonical listed name when the id is listed in the supplied rows. */
  name?: string;
  url: string;
  /** Listed rows (variants) for this id in the supplied rows. */
  rows: readonly HouseItemRow[];
}

export const MAX_AMBIGUITY_CANDIDATES = 10;

function candidateOf(row: HouseItemRow): ItemCandidate {
  return { id: row.id, name: row.name, quality: row.quality, url: itemUrl(row.id) };
}

function distinctById(rows: readonly HouseItemRow[]): HouseItemRow[] {
  const byId = new Map<number, HouseItemRow>();
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

function displayName(name: string): string {
  return name.length > 80 ? `${name.slice(0, 80)}…` : name;
}

function ambiguousError(
  query: string,
  pool: readonly ItemCandidate[],
  exact: boolean,
): UmbralError {
  const bounded = pool.slice(0, MAX_AMBIGUITY_CANDIDATES);
  const listing = bounded.map((c) => `${c.id} ${displayName(c.name)}`).join("; ");
  const more = pool.length > bounded.length ? ` (and ${pool.length - bounded.length} more)` : "";
  const message = exact
    ? `Item name "${query}" matches ${pool.length} different listed items exactly; refusing to pick one. Candidates (id name): ${listing}${more}.`
    : `Item name "${query}" does not exactly match one listed item; refusing to pick a close match. Closest listed items (id name): ${listing}${more}.`;
  const candidates: SearchItem[] = bounded.map((c) => ({
    id: c.id,
    name: c.name,
    quality: c.quality,
    url: c.url,
  }));
  return new UmbralError("ambiguous_item", message, {
    hint: "Use an exact item id or the exact listed name, or umbral_search to find the item.",
    candidates,
  });
}

/**
 * Resolves an id (number or numeric string, listed or not) or a name
 * (exact, case-insensitive, unique by item id) against listed rows.
 * Anything else fails ambiguous_item (bounded list) or not_found.
 */
export function resolveItem(input: unknown, rows: readonly HouseItemRow[]): ResolvedItem {
  if (typeof input === "number") {
    if (!Number.isSafeInteger(input) || input < 1) {
      throw new UmbralError(
        "validation",
        `Item id must be a positive integer; got ${String(input)}.`,
      );
    }
    const matched = rows.filter((row) => row.id === input);
    const resolved: ResolvedItem = {
      kind: "id",
      id: input,
      url: itemUrl(input),
      rows: matched,
    };
    const first = matched[0];
    if (first) resolved.name = first.name;
    return resolved;
  }

  if (typeof input !== "string" || input.trim().length === 0) {
    throw new UmbralError(
      "validation",
      "Item must be a positive integer id or a non-empty item name.",
    );
  }
  const query = input.trim();

  if (/^\d+$/.test(query)) {
    const id = Number(query);
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new UmbralError("validation", `Item id must be a positive integer; got "${query}".`);
    }
    return resolveItem(id, rows);
  }

  const lowered = query.toLowerCase();
  const distinct = distinctById(rows);
  const exact = distinct.filter((row) => row.name.toLowerCase() === lowered);
  if (exact.length === 1) {
    const row = exact[0] as HouseItemRow;
    return {
      kind: "id",
      id: row.id,
      name: row.name,
      url: itemUrl(row.id),
      rows: rows.filter((candidate) => candidate.id === row.id),
    };
  }
  if (exact.length > 1) {
    throw ambiguousError(query, exact.map(candidateOf), true);
  }

  const partial = distinct.filter((row) => row.name.toLowerCase().includes(lowered));
  if (partial.length > 0) {
    throw ambiguousError(query, partial.map(candidateOf), false);
  }

  throw new UmbralError("not_found", `No listed item named "${query}".`, {
    hint: "Use umbral_search to find items by part of a name.",
  });
}

/** Convenience wrapper over a parsed house snapshot. */
export function resolveItemFromSnapshot(
  input: unknown,
  snapshot: HouseItemsSnapshot,
): ResolvedItem {
  return resolveItem(input, snapshot.rows);
}

/**
 * Resolves an exact item name against /search results (which rank exact
 * matches first): exactly one distinct id wins, several exact ids are
 * ambiguous, partial-only matches are ambiguous, none is not_found.
 */
export function resolveSearchItemName(query: string, items: readonly SearchItem[]): number {
  const byId = new Map<number, SearchItem>();
  for (const item of items) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  const distinct = [...byId.values()].sort((a, b) => a.id - b.id);
  const toCandidate = (item: SearchItem): ItemCandidate => ({
    id: item.id,
    name: item.name,
    quality: item.quality,
    url: itemUrl(item.id),
  });
  const lowered = query.toLowerCase();
  const exact = distinct.filter((item) => item.name.toLowerCase() === lowered);
  if (exact.length === 1) {
    return (exact[0] as SearchItem).id;
  }
  if (exact.length > 1) {
    throw ambiguousError(query, exact.map(toCandidate), true);
  }
  const partial = distinct.filter((item) => item.name.toLowerCase().includes(lowered));
  if (partial.length > 0) {
    throw ambiguousError(query, partial.map(toCandidate), false);
  }
  throw new UmbralError("not_found", `No listed item named "${query}".`, {
    hint: "Use umbral_search to find items by part of a name.",
  });
}

/**
 * Resolves just the region (for region-wide tools): argument wins over
 * config, invalid values fail `validation` naming the source, and a
 * missing value fails `market_not_set` — never a guessed default.
 */
export function resolveRegionOnly(regionArg: unknown, config: Config): Region {
  if (regionArg !== undefined && regionArg !== null) {
    if (typeof regionArg === "string" && regionArg.trim().length > 0) {
      const region = normalizeRegion(regionArg);
      if (region !== undefined) return region;
      throw new UmbralError(
        "validation",
        `Invalid market selection: region: unsupported value ${JSON.stringify(regionArg)}; supported values are ${REGIONS.join(", ")}.`,
      );
    }
    throw new UmbralError(
      "validation",
      `Invalid market selection: region: expected one of ${REGIONS.join(", ")}.`,
    );
  }
  if (config.market.region !== undefined) return config.market.region;
  const issue = config.marketIssues.find((entry) => entry.dimension === "region");
  if (issue) {
    throw new UmbralError("validation", `Invalid market selection: ${issue.message}`);
  }
  throw new UmbralError(
    "market_not_set",
    "Market not set: region (pass region or set UMBRAL_REGION). A market value is never guessed.",
    {
      hint: "Pass region, or set UMBRAL_REGION / --region at launch.",
    },
  );
}
