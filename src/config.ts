// Launch configuration: --help/--version plus the three market defaults.
// Resolution is pure (argv + env in, typed result out) so it can be unit
// tested without starting the server. Help and version never consult the
// market values, and an invalid market value never prevents launch: the
// dimension is left unset (and recorded in `marketIssues`) so a tool call
// can later fail with validation/market_not_set naming the exact source.
// Valid arguments override the environment; a blank value counts as absent.

import { parseArgs } from "node:util";

import {
  canonicalRealmSlug,
  FACTIONS,
  type Faction,
  REALM_ARGS,
  REGIONS,
  type RealmArg,
  type RealmSlug,
  type Region,
} from "./types.ts";
import { VERSION } from "./version.ts";

export type MarketDimension = "region" | "realm" | "faction";

export interface MarketDefaults {
  region?: Region;
  /** Canonical slug (`normal` when `pve` was given). */
  realm?: RealmSlug;
  faction?: Faction;
}

export interface MarketConfigIssue {
  dimension: MarketDimension;
  source: "flag" | "env";
  /** The offending value as supplied (a market word, never a secret). */
  value: string;
  message: string;
}

export interface Config {
  market: MarketDefaults;
  marketIssues: readonly MarketConfigIssue[];
}

export type ParseResult =
  | { kind: "help"; text: string }
  | { kind: "version"; text: string }
  | { kind: "error"; message: string }
  | { kind: "ok"; config: Config };

export const MARKET_ENV_VARS: Record<MarketDimension, string> = {
  region: "UMBRAL_REGION",
  realm: "UMBRAL_REALM",
  faction: "UMBRAL_FACTION",
};

export const MARKET_FLAGS: Record<MarketDimension, string> = {
  region: "--region",
  realm: "--realm",
  faction: "--faction",
};

export const HELP_TEXT = `umbral-mcp v${VERSION} — Umbral Market MCP server (WoW: Forever auction houses)

Usage:
  bunx umbral-mcp [options]
  umbral [options]

Options:
  --region <eu|us>                          Market region (overrides UMBRAL_REGION)
  --realm <normal|pve|pvp|rp|rppvp>         Realm type (overrides UMBRAL_REALM;
                                            pve is the alias for normal)
  --faction <alliance|horde|neutral>        Faction house (overrides UMBRAL_FACTION;
                                            neutral is the Blackwater house)
  --help, -h                                Show this help and exit 0
  --version, -v                             Show package version and exit 0

Environment variables:
  UMBRAL_REGION       eu or us
  UMBRAL_REALM        normal, pve, pvp, rp or rppvp
  UMBRAL_FACTION      alliance, horde or neutral (neutral = Blackwater)

Market selection:
  Tool calls take region, realm and faction arguments first, then the flags
  and variables above. A valid argument always overrides the configuration.
  A missing value is never guessed: the call fails naming the argument and
  the matching variable (--region/UMBRAL_REGION, --realm/UMBRAL_REALM,
  --faction/UMBRAL_FACTION). Launch, --help and --version need no market
  configuration at all; an invalid configured value only fails the tool
  call that needs that market, naming the offending source.

No account or API key is needed. Every result credits Data by
Umbral Market (https://umbralmarket.com/forever).

Tools:
  Raw data: umbral_houses, umbral_search, umbral_item, umbral_item_history,
    umbral_tooltip, umbral_house_items, umbral_house_history, umbral_recipes
  Crafting & prices: umbral_crafting_profit, umbral_craft_cost,
    umbral_shopping_list, umbral_price_check
  Market signals: umbral_deals, umbral_trends, umbral_compare_houses,
    umbral_market_summary
  Query: umbral_query, umbral_schema
`;

export function normalizeRegion(raw: string): Region | undefined {
  const value = raw.trim().toLowerCase();
  return (REGIONS as readonly string[]).includes(value) ? (value as Region) : undefined;
}

export function normalizeFaction(raw: string): Faction | undefined {
  const value = raw.trim().toLowerCase();
  return (FACTIONS as readonly string[]).includes(value) ? (value as Faction) : undefined;
}

export function normalizeRealmArg(raw: string): RealmArg | undefined {
  const value = raw.trim().toLowerCase();
  return (REALM_ARGS as readonly string[]).includes(value) ? (value as RealmArg) : undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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

function issueMessage(dimension: MarketDimension, source: "flag" | "env", value: string): string {
  const flag = MARKET_FLAGS[dimension];
  const envVar = MARKET_ENV_VARS[dimension];
  const named = source === "flag" ? `argument ${flag}` : `environment variable ${envVar}`;
  return `Invalid value "${value}" for ${dimension} from ${named}: supported values are ${supportedValues(dimension)}.`;
}

interface DimensionResolution<T> {
  value?: T;
  issue?: MarketConfigIssue;
}

function resolveDimension<T>(
  dimension: MarketDimension,
  flagValue: string | undefined,
  envValue: string | undefined,
  normalize: (raw: string) => T | undefined,
): DimensionResolution<T> {
  const flag = nonEmpty(flagValue);
  if (flag !== undefined) {
    const normalized = normalize(flag);
    if (normalized !== undefined) return { value: normalized };
    return {
      issue: {
        dimension,
        source: "flag",
        value: flag,
        message: issueMessage(dimension, "flag", flag),
      },
    };
  }
  const env = nonEmpty(envValue);
  if (env !== undefined) {
    const normalized = normalize(env);
    if (normalized !== undefined) return { value: normalized };
    return {
      issue: {
        dimension,
        source: "env",
        value: env,
        message: issueMessage(dimension, "env", env),
      },
    };
  }
  return {};
}

export function parseConfig(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): ParseResult {
  let values: {
    region?: string;
    realm?: string;
    faction?: string;
    help?: boolean;
    version?: boolean;
  };
  try {
    const parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        region: { type: "string" },
        realm: { type: "string" },
        faction: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
    values = parsed.values;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      kind: "error",
      message: `Invalid arguments: ${detail}. Run with --help for usage.`,
    };
  }

  // Help and version answer without any configuration, however invalid.
  if (values.help) {
    return { kind: "help", text: HELP_TEXT };
  }
  if (values.version) {
    return { kind: "version", text: `${VERSION}\n` };
  }

  const region = resolveDimension("region", values.region, env.UMBRAL_REGION, normalizeRegion);
  const realmArg = resolveDimension("realm", values.realm, env.UMBRAL_REALM, normalizeRealmArg);
  const faction = resolveDimension("faction", values.faction, env.UMBRAL_FACTION, normalizeFaction);

  const issues: MarketConfigIssue[] = [];
  for (const resolved of [region, realmArg, faction]) {
    if (resolved.issue) issues.push(resolved.issue);
  }

  const market: MarketDefaults = {};
  if (region.value !== undefined) market.region = region.value;
  if (realmArg.value !== undefined) market.realm = canonicalRealmSlug(realmArg.value);
  if (faction.value !== undefined) market.faction = faction.value;

  return { kind: "ok", config: { market, marketIssues: issues } };
}
