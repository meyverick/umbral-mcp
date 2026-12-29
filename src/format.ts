// Result formatting shared by every tool: the canonical Umbral credit,
// item page links, integer-copper money text, publish-time freshness,
// bounded deterministic paging, and the 60,000-character payload cap.
// Nothing here invents a price or a timestamp: unknown money stays null
// and an unknown publish time stays null (and stale).

import { MAX_RESULT_CHARS, UmbralError } from "./errors.ts";
import type { MarketSummary } from "./types.ts";

// ---------------------------------------------------------------------------
// Attribution (terms rule 1: a visible "Data by Umbral Market" link).

export const ATTRIBUTION_TEXT = "Data by Umbral Market";
export const ATTRIBUTION_URL = "https://umbralmarket.com/forever";
export const ATTRIBUTION_HTML = `<a href="${ATTRIBUTION_URL}">${ATTRIBUTION_TEXT}</a>`;

export interface Attribution {
  text: typeof ATTRIBUTION_TEXT;
  url: typeof ATTRIBUTION_URL;
  html: string;
}

export const ATTRIBUTION: Attribution = {
  text: ATTRIBUTION_TEXT,
  url: ATTRIBUTION_URL,
  html: ATTRIBUTION_HTML,
};

/** An item's Umbral Market page (terms rule 2). */
export function itemUrl(id: number): string {
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new UmbralError(
      "validation",
      `itemUrl requires a positive integer item id; got ${String(id)}.`,
    );
  }
  return `https://umbralmarket.com/forever/item/${id}`;
}

// ---------------------------------------------------------------------------
// Money: integer copper internally, readable text at the edge.

/**
 * Formats integer copper as gold/silver/copper text.
 * 123456 -> "12g 34s 56c", 10000 -> "1g 0s 0c", 100 -> "1s 0c", 5 -> "5c".
 */
export function formatCopper(copper: number): string {
  if (!Number.isSafeInteger(copper) || copper < 0) {
    throw new UmbralError(
      "validation",
      `Copper amounts must be non-negative integers; got ${String(copper)}.`,
    );
  }
  const gold = Math.floor(copper / 10000);
  const remainder = copper % 10000;
  const silver = Math.floor(remainder / 100);
  const rest = remainder % 100;
  const parts: string[] = [];
  if (gold > 0) parts.push(`${gold}g`);
  if (gold > 0 || silver > 0) parts.push(`${silver}s`);
  parts.push(`${rest}c`);
  return parts.join(" ");
}

/** Readable money text, or null when the price is unknown (never "0c"). */
export function moneyText(copper: number | null | undefined): string | null {
  if (copper === null || copper === undefined) return null;
  return formatCopper(copper);
}

/** `{<name>: copper, <name>_text: "12g 34s 56c"}` fragment; nulls stay null. */
export function moneyFields(
  name: string,
  copper: number | null | undefined,
): Record<string, number | string | null> {
  if (copper === null || copper === undefined) {
    return { [name]: null, [`${name}_text`]: null };
  }
  return { [name]: copper, [`${name}_text`]: formatCopper(copper) };
}

// ---------------------------------------------------------------------------
// Freshness: publish time is upstream's, never the fetch time.

export const STALE_AFTER_MS = 3 * 60 * 60 * 1000;

export interface Freshness {
  /** ISO publish time, or null when upstream reported none. */
  published_at: string | null;
  published_at_unix: number | null;
  age_seconds: number | null;
  stale: boolean;
}

export function freshness(publishedAtUnixSec: number | null | undefined, nowMs: number): Freshness {
  if (publishedAtUnixSec === null || publishedAtUnixSec === undefined) {
    return { published_at: null, published_at_unix: null, age_seconds: null, stale: true };
  }
  if (!Number.isSafeInteger(publishedAtUnixSec) || publishedAtUnixSec < 0) {
    throw new UmbralError(
      "validation",
      `Publish time must be a non-negative integer (unix seconds); got ${String(publishedAtUnixSec)}.`,
    );
  }
  const publishedMs = publishedAtUnixSec * 1000;
  const ageMs = Math.max(0, nowMs - publishedMs);
  return {
    published_at: new Date(publishedMs).toISOString(),
    published_at_unix: publishedAtUnixSec,
    age_seconds: Math.floor(ageMs / 1000),
    stale: ageMs > STALE_AFTER_MS,
  };
}

export interface ResultMetaOptions {
  market?: MarketSummary;
  publishedAtUnixSec?: number | null;
  nowMs: number;
  /**
   * Global tools with no publish time at all (search, recipes) omit the
   * `stale` field instead of asserting `stale: true` beside a null
   * publish time. Market-data tools keep the field.
   */
  omitStaleWhenUnpublished?: boolean;
}

/** Attribution + scoped market + publish-time freshness for a result. */
export function buildResultMeta(options: ResultMetaOptions): Record<string, unknown> {
  const meta: Record<string, unknown> = { attribution: ATTRIBUTION };
  if (options.market !== undefined) meta.market = options.market;
  const fresh = freshness(options.publishedAtUnixSec, options.nowMs);
  Object.assign(meta, fresh);
  if (options.omitStaleWhenUnpublished && fresh.published_at === null) delete meta.stale;
  return meta;
}

// ---------------------------------------------------------------------------
// Paging: default 20 rows, maximum 200, offset-continuation. For an
// unchanged, identically ordered dataset, successive next_offset pages
// cover every row exactly once.

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 200;
export const MAX_PAYLOAD_CHARS = MAX_RESULT_CHARS;

export interface PageInfo {
  limit: number;
  offset: number;
  total: number;
  returned: number;
  has_more: boolean;
  /** Continuation offset for the next page, or null when nothing remains. */
  next_offset: number | null;
  /** True when the character cap (not the row limit) cut this page short. */
  truncated: boolean;
}

export interface PageRequest {
  limit?: unknown;
  offset?: unknown;
}

export function normalizeLimit(limit: unknown): number {
  if (limit === undefined) return DEFAULT_PAGE_LIMIT;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_PAGE_LIMIT
  ) {
    throw new UmbralError(
      "validation",
      `limit must be an integer between 1 and ${MAX_PAGE_LIMIT} (maximum ${MAX_PAGE_LIMIT}, default ${DEFAULT_PAGE_LIMIT}); got ${formatOffending(limit)}.`,
    );
  }
  return limit;
}

export function normalizeOffset(offset: unknown): number {
  if (offset === undefined) return 0;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
    throw new UmbralError(
      "validation",
      `offset must be a non-negative integer; got ${formatOffending(offset)}.`,
    );
  }
  return offset;
}

function formatOffending(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value.slice(0, 40));
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }
  return typeof value;
}

function pageInfo(
  total: number,
  limit: number,
  offset: number,
  returned: number,
  truncated: boolean,
): PageInfo {
  const hasMore = offset + returned < total;
  return {
    limit,
    offset,
    total,
    returned,
    has_more: hasMore,
    next_offset: hasMore ? offset + returned : null,
    truncated,
  };
}

export interface PagedRows<T> {
  pageRows: readonly T[];
  page: PageInfo;
}

/** One deterministic page of an already filtered/sorted row list. */
export function paginateRows<T>(rows: readonly T[], request: PageRequest = {}): PagedRows<T> {
  const limit = normalizeLimit(request.limit);
  const offset = normalizeOffset(request.offset);
  const pageRows = rows.slice(offset, offset + limit);
  return { pageRows, page: pageInfo(rows.length, limit, offset, pageRows.length, false) };
}

// ---------------------------------------------------------------------------
// Payload cap: the encoded JSON (escaping and metadata included) must
// stay within 60,000 characters. The largest prefix of the requested
// page that fits is returned; anything cut by the cap reports
// `truncated: true` with `next_offset` pointing at the first omitted row.

export function encodeResult(data: unknown, maxChars: number = MAX_PAYLOAD_CHARS): string {
  const text = JSON.stringify(data);
  if (text.length > maxChars) {
    throw new UmbralError(
      "validation",
      `Result encodes to ${text.length} characters, over the ${maxChars}-character limit.`,
    );
  }
  return text;
}

export interface BuildPagedOptions<T> {
  limit?: unknown;
  offset?: unknown;
  maxChars?: number;
  make: (pageRows: readonly T[], page: PageInfo) => Record<string, unknown>;
}

export function buildPagedResult<T>(
  rows: readonly T[],
  options: BuildPagedOptions<T>,
): Record<string, unknown> {
  const limit = normalizeLimit(options.limit);
  const offset = normalizeOffset(options.offset);
  const maxChars = options.maxChars ?? MAX_PAYLOAD_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) {
    throw new UmbralError(
      "validation",
      `maxChars must be a positive integer; got ${String(maxChars)}.`,
    );
  }
  const slice = rows.slice(offset, offset + limit);
  // Largest fitting prefix: measures the real encoded JSON, so escaping
  // and metadata are accounted for exactly. Pages are at most 200 rows,
  // so this bounded search stays cheap.
  let firstRowEncodedLength: number | undefined;
  for (let returned = slice.length; returned >= 0; returned -= 1) {
    const truncated = returned < slice.length;
    const info = pageInfo(rows.length, limit, offset, returned, truncated);
    const payload = options.make(slice.slice(0, returned), info);
    const encodedLength = JSON.stringify(payload).length;
    if (returned === 1) firstRowEncodedLength = encodedLength;
    if (encodedLength <= maxChars) {
      if (returned === 0 && slice.length > 0) {
        // Returning zero rows would leave next_offset at this same
        // offset forever; fail actionably instead of silently skipping.
        throw new UmbralError(
          "validation",
          `The first row at offset ${offset} alone encodes to ${firstRowEncodedLength ?? maxChars + 1} characters within this result, over the ${maxChars}-character limit; narrow the filters so the first matching row fits.`,
        );
      }
      return payload;
    }
  }
  throw new UmbralError(
    "validation",
    `Result metadata alone exceeds the ${maxChars}-character limit; no rows can be returned.`,
  );
}
