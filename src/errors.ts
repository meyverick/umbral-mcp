// Structured MCP error model. Every tool failure is an MCP error result
// whose text is JSON `{error:{code,message,status?,hint?}}`; the code
// strings are contract (docs and clients quote them verbatim).

import type { SearchItem } from "./types.ts";

/** Every result's encoded JSON text stays within this many characters. */
export const MAX_RESULT_CHARS = 60_000;

const TRUNCATION_MARKER = "… [truncated]";
const MAX_HINT_CHARS_BEFORE_MESSAGE_CUT = 1_000;

export type ErrorCode =
  | "validation"
  | "market_not_set"
  | "not_found"
  | "ambiguous_item"
  | "rate_limit"
  | "upstream"
  | "timeout"
  | "network"
  | "query_rejected"
  | "query_failed"
  | "query_timeout";

export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  status?: number;
  hint?: string;
}

export interface UmbralErrorOptions {
  status?: number;
  hint?: string;
  retryAfterMs?: number;
  cause?: unknown;
  /** Programmatic candidates for ambiguous_item; serialized only inside `message`. */
  candidates?: readonly SearchItem[];
}

export class UmbralError extends Error {
  readonly code: ErrorCode;
  readonly status?: number;
  readonly hint?: string;
  /** Upstream Retry-After in ms (429 only); never serialized to clients. */
  readonly retryAfterMs?: number;
  readonly candidates?: readonly SearchItem[];

  constructor(code: ErrorCode, message: string, options: UmbralErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "UmbralError";
    this.code = code;
    this.status = options.status;
    this.hint = options.hint;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
    this.candidates = options.candidates;
  }

  toPayload(): ErrorPayload {
    const payload: ErrorPayload = { code: this.code, message: this.message };
    if (this.status !== undefined) payload.status = this.status;
    if (this.hint !== undefined) payload.hint = this.hint;
    return payload;
  }
}

export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export function toOkResult(data: unknown): McpToolResult {
  const text = JSON.stringify(data) ?? "null";
  if (text.length > MAX_RESULT_CHARS) {
    throw new UmbralError(
      "validation",
      `Result encodes to ${text.length} characters, over the ${MAX_RESULT_CHARS}-character limit; narrow the filters or page through the rows.`,
    );
  }
  return { content: [{ type: "text", text }] };
}

function encodeErrorPayload(payload: ErrorPayload): string {
  return JSON.stringify({ error: payload });
}

/**
 * Encodes an error payload within the wire cap. Normal messages are
 * preserved verbatim; an oversized hint is cut first, then the message
 * keeps its longest fitting prefix (measured on the real encoded JSON,
 * so escaping expansion counts). Code, status and hint presence are
 * always preserved.
 */
function encodeBoundedErrorPayload(payload: ErrorPayload): string {
  if (encodeErrorPayload(payload).length <= MAX_RESULT_CHARS) {
    return encodeErrorPayload(payload);
  }
  const build = (message: string, hint: string | undefined): ErrorPayload => {
    const bounded: ErrorPayload = { code: payload.code, message };
    if (payload.status !== undefined) bounded.status = payload.status;
    if (hint !== undefined) bounded.hint = hint;
    return bounded;
  };
  let hint = payload.hint;
  if (hint !== undefined && hint.length > MAX_HINT_CHARS_BEFORE_MESSAGE_CUT) {
    hint = hint.slice(0, MAX_HINT_CHARS_BEFORE_MESSAGE_CUT) + TRUNCATION_MARKER;
  }
  const withCappedHint = encodeErrorPayload(build(payload.message, hint));
  if (withCappedHint.length <= MAX_RESULT_CHARS) {
    return withCappedHint;
  }
  let lo = 0;
  let hi = payload.message.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = encodeErrorPayload(
      build(payload.message.slice(0, mid) + TRUNCATION_MARKER, hint),
    );
    if (candidate.length <= MAX_RESULT_CHARS) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const bounded = encodeErrorPayload(build(payload.message.slice(0, lo) + TRUNCATION_MARKER, hint));
  if (bounded.length <= MAX_RESULT_CHARS) {
    return bounded;
  }
  return encodeErrorPayload(build(TRUNCATION_MARKER, hint === undefined ? undefined : ""));
}

/** MCP error result: JSON text carrying `{error:{code,message,status?,hint?}}`. */
export function toErrorResult(err: unknown): McpToolResult {
  const payload: ErrorPayload =
    err instanceof UmbralError
      ? err.toPayload()
      : {
          // Unknown failures lose their original message (and any stack):
          // a lower layer may embed a URL or header in it.
          code: "upstream",
          message: "Unexpected error while reading Umbral Market data.",
        };
  return {
    isError: true,
    content: [{ type: "text", text: encodeBoundedErrorPayload(payload) }],
  };
}
