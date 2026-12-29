// Shared helpers for tool handlers: dependency bundle, market/item
// resolution, argument validation, money pairs and result metadata.
// Handlers validate every argument here so failures are structured
// UmbralError results, never SDK-level rejects or guessed values.

import type { z } from "zod";

import type { Config } from "../config.ts";
import { UmbralError } from "../errors.ts";
import { buildResultMeta, freshness, moneyFields } from "../format.ts";
import { type MarketRequest, resolveItem, resolveMarket, resolveRegionOnly } from "../resolve.ts";
import type { SnapshotStore } from "../store.ts";
import type { MarketSummary, Region, SelectedMarket } from "../types.ts";
import type { UpstreamLike } from "../upstream.ts";

export interface ToolDeps {
  config: Config;
  store: SnapshotStore;
  client: UpstreamLike;
  now?: () => number;
}

export function nowOf(deps: ToolDeps): number {
  return deps.now ? deps.now() : Date.now();
}

export function resolveRegionArg(deps: ToolDeps, region: unknown): Region {
  return resolveRegionOnly(region, deps.config);
}

export async function resolveMarketArg(
  deps: ToolDeps,
  args: MarketRequest,
): Promise<SelectedMarket> {
  return resolveMarket(args, { config: deps.config, store: deps.store });
}

export function marketSummaryOf(market: SelectedMarket): MarketSummary {
  return {
    region: market.region,
    realm: market.realm,
    faction: market.faction,
    house_id: market.houseId,
    set: market.set,
  };
}

export interface ResultMetaInput {
  market?: MarketSummary;
  publishedAtUnixSec?: number | null;
  omitStaleWhenUnpublished?: boolean;
}

/** Attribution + scoped market + publish-time freshness, with the injected clock. */
export function metaFor(deps: ToolDeps, input: ResultMetaInput = {}): Record<string, unknown> {
  return buildResultMeta({
    market: input.market,
    publishedAtUnixSec: input.publishedAtUnixSec ?? null,
    nowMs: nowOf(deps),
    omitStaleWhenUnpublished: input.omitStaleWhenUnpublished,
  });
}

export function isoFromUnix(unixSec: number): string {
  return new Date(unixSec * 1000).toISOString();
}

export function staleAt(unixSec: number | null | undefined, nowMs: number): boolean {
  return freshness(unixSec, nowMs).stale;
}

function describeValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value.slice(0, 40));
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }
  return typeof value;
}

/** Note surfaced when averaged prices carry a fractional copper value. */
export const AVERAGE_ROUNDING_NOTE = "Averaged values are rounded to the nearest copper.";

/**
 * Integer copper with its `_text` companion. Fractional upstream values
 * are averages (daily/hourly means, TSM estimates): both the number and
 * the text are rounded to the nearest whole copper (half up,
 * `Math.round`), so the pair always satisfies
 * `text === formatCopper(value)`. Parsed snapshots keep the raw
 * fractional value; rounding happens only here, at this single wire
 * choke point.
 */
export function moneyPair(
  name: string,
  copper: number | null | undefined,
): Record<string, number | string | null> {
  if (copper === null || copper === undefined) return moneyFields(name, null);
  return moneyFields(name, Math.round(copper));
}

/** True when any value is a fractional (averaged) copper amount. */
export function hasFractionalMoney(values: readonly (number | null | undefined)[]): boolean {
  return values.some((value) => typeof value === "number" && !Number.isInteger(value));
}

interface ZodSchemaInternals {
  shape?: unknown;
  element?: unknown;
  unwrap?: () => unknown;
  _zod?: {
    def?: {
      type?: string;
      shape?: unknown;
      element?: unknown;
      innerType?: unknown;
    };
  };
}

function asInternals(schema: unknown): ZodSchemaInternals | undefined {
  return schema !== null && typeof schema === "object" ? (schema as ZodSchemaInternals) : undefined;
}

function objectShapeOf(schema: unknown): Record<string, unknown> | undefined {
  const internals = asInternals(schema);
  if (!internals) return undefined;
  if (internals.shape !== null && typeof internals.shape === "object") {
    return internals.shape as Record<string, unknown>;
  }
  const defShape = internals._zod?.def?.shape;
  if (typeof defShape === "function") {
    const produced: unknown = (defShape as () => unknown)();
    if (produced !== null && typeof produced === "object") {
      return produced as Record<string, unknown>;
    }
    return undefined;
  }
  if (defShape !== null && typeof defShape === "object") {
    return defShape as Record<string, unknown>;
  }
  return undefined;
}

function unwrapSchema(schema: unknown): unknown {
  let current = schema;
  for (let i = 0; i < 4; i += 1) {
    const internals = asInternals(current);
    if (!internals) return current;
    // Only optionals unwrap here: an array's own unwrap() would step
    // past the array into its element type.
    const defType = internals._zod?.def?.type;
    if (defType !== "optional") return current;
    if (typeof internals.unwrap === "function") {
      const next: unknown = internals.unwrap();
      if (next === current) return current;
      current = next;
      continue;
    }
    const inner = internals._zod?.def?.innerType;
    if (inner !== undefined && inner !== current) {
      current = inner;
      continue;
    }
    return current;
  }
  return current;
}

/** Object shape of an array-of-objects field (e.g. `items[]`), when present. */
function arrayElementShapeOf(fieldSchema: unknown): Record<string, unknown> | undefined {
  const unwrapped = asInternals(unwrapSchema(fieldSchema));
  if (!unwrapped) return undefined;
  const element = unwrapped.element ?? unwrapped._zod?.def?.element;
  return element === undefined ? undefined : objectShapeOf(element);
}

/**
 * Parses raw tool arguments with a tool's zod schema into a structured
 * validation error. Unknown arguments are rejected by name (including
 * inside `items[]`/`price_overrides[]` entries), naming the accepted
 * arguments, instead of being silently stripped.
 */
export function parseToolArgs<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const record: unknown = raw ?? {};
  if (record !== null && typeof record === "object" && !Array.isArray(record)) {
    const recordObject = record as Record<string, unknown>;
    const shape = objectShapeOf(schema);
    if (shape !== undefined) {
      const accepted = Object.keys(shape);
      const unknownKeys = Object.keys(recordObject).filter((key) => !accepted.includes(key));
      if (unknownKeys.length > 0) {
        throw new UmbralError(
          "validation",
          `Unknown argument${unknownKeys.length === 1 ? "" : "s"} ${unknownKeys.map((key) => JSON.stringify(key)).join(", ")}; accepted arguments are: ${accepted.length > 0 ? accepted.join(", ") : "(none)"}.`,
        );
      }
      for (const [key, fieldSchema] of Object.entries(shape)) {
        const elementShape = arrayElementShapeOf(fieldSchema);
        if (elementShape === undefined) continue;
        const value = recordObject[key];
        if (!Array.isArray(value)) continue;
        const elementAccepted = Object.keys(elementShape);
        value.forEach((entry, index) => {
          if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return;
          const unknownEntryKeys = Object.keys(entry).filter(
            (entryKey) => !elementAccepted.includes(entryKey),
          );
          if (unknownEntryKeys.length > 0) {
            throw new UmbralError(
              "validation",
              `Unknown argument${unknownEntryKeys.length === 1 ? "" : "s"} ${unknownEntryKeys.map((entryKey) => JSON.stringify(`${key}[${index}].${entryKey}`)).join(", ")}; accepted arguments for ${key}[] entries are: ${elementAccepted.join(", ")}.`,
            );
          }
        });
      }
    }
  }
  const result = schema.safeParse(record);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`)
      .join("; ");
    throw new UmbralError("validation", `Invalid arguments: ${detail}.`);
  }
  return result.data;
}

export function reqStringArg(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new UmbralError(
      "validation",
      `${name} is required and must be a non-empty string; got ${describeValue(value)}.`,
    );
  }
  return value.trim();
}

export function optStringArg(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new UmbralError("validation", `${name} must be a string; got ${describeValue(value)}.`);
  }
  return value;
}

export interface IntBounds {
  min?: number;
  max?: number;
}

/** Validates an integer argument (number or numeric string) within optional bounds. */
export function intArg(value: unknown, name: string, bounds: IntBounds = {}): number | undefined {
  if (value === undefined || value === null) return undefined;
  let parsed: number;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    throw new UmbralError("validation", `${name} must be an integer; got ${describeValue(value)}.`);
  }
  if (!Number.isSafeInteger(parsed)) {
    throw new UmbralError("validation", `${name} must be an integer; got ${describeValue(value)}.`);
  }
  if (bounds.min !== undefined && parsed < bounds.min) {
    throw new UmbralError("validation", `${name} must be at least ${bounds.min}; got ${parsed}.`);
  }
  if (bounds.max !== undefined && parsed > bounds.max) {
    throw new UmbralError("validation", `${name} must be at most ${bounds.max}; got ${parsed}.`);
  }
  return parsed;
}

/** A required positive-integer id argument (number or numeric string). */
export function reqIdArg(value: unknown, name: string): number {
  const parsed = intArg(value, name, { min: 1 });
  if (parsed === undefined) {
    throw new UmbralError(
      "validation",
      `${name} is required and must be a positive integer id; got ${describeValue(value)}.`,
    );
  }
  return parsed;
}

export type ItemRef = { kind: "id"; id: number } | { kind: "name"; name: string };

/** Classifies an item argument as a numeric id or a name, validating either. */
export function parseItemRef(input: unknown): ItemRef {
  if (typeof input === "number") {
    if (!Number.isSafeInteger(input) || input < 1) {
      throw new UmbralError(
        "validation",
        `item id must be a positive integer; got ${String(input)}.`,
      );
    }
    return { kind: "id", id: input };
  }
  if (typeof input === "string" && input.trim().length > 0) {
    const trimmed = input.trim();
    if (/^\d+$/.test(trimmed)) {
      const id = Number(trimmed);
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new UmbralError(
          "validation",
          `item id must be a positive integer; got "${trimmed}".`,
        );
      }
      return { kind: "id", id };
    }
    return { kind: "name", name: trimmed };
  }
  throw new UmbralError(
    "validation",
    "item is required and must be a positive integer id or a non-empty item name.",
  );
}

/**
 * Resolves an item argument inside one house: numeric ids need no
 * lookup; names resolve exactly (case-insensitive, unique by id)
 * against that house's listed rows, fetching the snapshot if needed.
 */
export async function resolveItemIdForHouse(
  deps: ToolDeps,
  market: SelectedMarket,
  input: unknown,
): Promise<number> {
  const ref = parseItemRef(input);
  if (ref.kind === "id") return ref.id;
  const view = await deps.store.getHouseItems(market);
  return resolveItem(ref.name, view.items.rows).id;
}
