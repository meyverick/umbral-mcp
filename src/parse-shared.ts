// Low-level response-validation helpers shared by the endpoint parsers
// in parse.ts: every upstream answer is checked field by field before
// any number is computed with, and a missing or mistyped authoritative
// field fails as `upstream` naming the exact path.

import { UmbralError } from "./errors.ts";

export function fail(path: string, expected: string): never {
  throw new UmbralError(
    "upstream",
    `Umbral Market response is missing or invalid at ${path}: expected ${expected}.`,
  );
}

export type UnknownRecord = Record<string, unknown>;

export function asRecord(value: unknown, path: string): UnknownRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(path, "an object");
  }
  return value as UnknownRecord;
}

export function asArray(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(path, "an array");
  return value;
}

export function reqInt(
  value: unknown,
  path: string,
  bounds: { min?: number; max?: number } = {},
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail(path, "an integer");
  }
  const num = value as number;
  if (bounds.min !== undefined && num < bounds.min) fail(path, `an integer >= ${bounds.min}`);
  if (bounds.max !== undefined && num > bounds.max) fail(path, `an integer <= ${bounds.max}`);
  return num;
}

export function reqNumber(value: unknown, path: string, min = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) {
    fail(path, `a number >= ${min}`);
  }
  return value;
}

/** Integer copper price, or null when upstream lists no price. */
export function copperOrNull(value: unknown, path: string): number | null {
  if (value === null) return null;
  return reqInt(value, path, { min: 0 });
}

export function numberOrNull(value: unknown, path: string): number | null {
  if (value === null) return null;
  return reqNumber(value, path);
}

/** Signed finite number or null (live `chg24` falls below zero when a price fell). */
export function signedNumberOrNull(value: unknown, path: string): number | null {
  if (value === null) return null;
  return reqNumber(value, path, Number.NEGATIVE_INFINITY);
}

/**
 * Publish time of a bulk payload: live `/items` and `/history` carry
 * `ts` (plus `scanned`), not `updated`; fall back to `updated` only
 * when no `ts` is reported.
 */
export function publishTimeOf(root: UnknownRecord): number | undefined {
  if (root.ts !== undefined) return reqInt(root.ts, "ts", { min: 0 });
  if (root.updated !== undefined) return reqInt(root.updated, "updated", { min: 0 });
  return undefined;
}

export function intOrNull(
  value: unknown,
  path: string,
  bounds: { min?: number; max?: number } = {},
): number | null {
  if (value === null) return null;
  return reqInt(value, path, bounds);
}

export function reqString(value: unknown, path: string, nonempty = true): string {
  if (typeof value !== "string" || (nonempty && value.trim().length === 0)) {
    fail(path, nonempty ? "a non-empty string" : "a string");
  }
  return value as string;
}

export function optString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") fail(path, "a string");
  return value as string;
}

export function optInt(
  value: unknown,
  path: string,
  bounds: { min?: number; max?: number } = {},
): number | undefined {
  if (value === undefined) return undefined;
  return reqInt(value, path, bounds);
}

export function optCopperOrNullColumn(
  present: boolean,
  value: unknown,
  path: string,
): number | null | undefined {
  if (!present) return undefined;
  return copperOrNull(value, path);
}

export function stringOrNumberOrNull(value: unknown, path: string): string | number | null {
  if (value === null || typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return fail(path, "a string, number, or null");
}

export function columnIndex(fields: readonly string[], name: string, path: string): number {
  const index = fields.indexOf(name);
  if (index < 0) fail(path, `a fields list containing "${name}"`);
  return index;
}

export function parseFields(value: unknown, path: string): readonly string[] {
  const raw = asArray(value, path);
  return raw.map((entry, i) => reqString(entry, `${path}[${i}]`));
}
