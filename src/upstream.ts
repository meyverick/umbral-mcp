// HTTP client for Umbral Market: fixed-origin HTTPS GET only, identified
// with a descriptive User-Agent, compressed responses accepted, paced
// conservatively per endpoint (well under their 200/minute ceiling),
// identical concurrent lookups sharing one in-flight request, and a
// single bounded retry for 429 (short Retry-After), server errors,
// network failures and 30s timeouts. fetch/clock/sleep are injected so
// tests run fully offline. Successful replies ignore Retry-After.

import { UmbralError } from "./errors.ts";
import { USER_AGENT } from "./version.ts";

export const UPSTREAM_ORIGIN = "https://umbralmarket.com";
export const API_PREFIX = "/api/forever/v1";

export const REQUEST_TIMEOUT_MS = 30_000;
/**
 * Retry-attempt deadline at production scale: the first attempt gets
 * REQUEST_TIMEOUT_MS (30 s), the single retry gets 25 s, so a hung
 * endpoint answers within 30 + 0.5 + 25 s — inside a 60 s client
 * timeout, which then still receives our structured `timeout` error.
 */
export const RETRY_TIMEOUT_MS = 25_000;
export const MAX_RETRY_AFTER_MS = 10_000;
/** Cap for honouring a 429 Retry-After wait on later same-endpoint calls. */
export const MAX_RATE_LIMIT_BLOCK_MS = 3_600_000;
/** 60 requests/minute/endpoint: a conservative third of the 200 ceiling. */
export const DEFAULT_MIN_INTERVAL_MS = 1_000;
export const RETRY_DELAY_MS = 500;
/** Bound for reading a 429 body on the final (non-retried) rate_limit path. */
export const RATE_LIMIT_BODY_READ_MS = 500;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type QueryValue = string | number | boolean | undefined | null;
export type QueryParams = Readonly<Record<string, QueryValue>>;

/** The slice of the client the snapshot store depends on. */
export interface UpstreamLike {
  getJson(path: string, query?: QueryParams): Promise<unknown>;
}

/** One attempt's fully-read response: status, header and body text. */
interface AttemptOutcome {
  status: number;
  retryAfterHeader: string | null;
  bodyText: string;
}

export interface UpstreamOptions {
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Deadline for the single retry attempt (default scales below timeoutMs; 25s at production scale). */
  retryTimeoutMs?: number;
  minIntervalMs?: number;
  retryDelayMs?: number;
}

interface RateLimitBlock {
  untilMs: number;
  upstreamText?: string;
}

function buildUpstreamUrlObject(path: string, query?: QueryParams): URL {
  if (
    typeof path !== "string" ||
    !path.startsWith(`${API_PREFIX}/`) ||
    path.includes("://") ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.includes("//") ||
    path.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw new UmbralError(
      "validation",
      `Upstream path must be a fixed-origin ${API_PREFIX} path without query or traversal segments; got ${JSON.stringify(String(path).slice(0, 80))}.`,
    );
  }
  let url: URL;
  try {
    url = new URL(`${UPSTREAM_ORIGIN}${path}`);
  } catch {
    throw new UmbralError(
      "validation",
      `Upstream path is not a valid URL path: ${JSON.stringify(String(path).slice(0, 80))}.`,
    );
  }
  if (url.origin !== UPSTREAM_ORIGIN || url.protocol !== "https:") {
    throw new UmbralError("validation", "Upstream requests are fixed to the Umbral Market origin.");
  }
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

export function buildUpstreamUrl(path: string, query?: QueryParams): string {
  return buildUpstreamUrlObject(path, query).toString();
}

function endpointKey(pathname: string): string {
  return pathname.replace(/\/\d+(?=\/|$)/g, "/{id}");
}

function parseRetryAfterMs(header: string | null, nowMs: number): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return asSeconds * 1000;
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    return Math.max(0, asDate - nowMs);
  }
  return undefined;
}

const MESSAGE_KEYS = ["message", "error", "detail", "title"] as const;

function findMessage(value: unknown, depth: number): string | undefined {
  if (depth > 4 || value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  for (const key of MESSAGE_KEYS) {
    const entry = record[key];
    if (typeof entry === "string" && entry.trim().length > 0) return entry;
    if (entry !== null && typeof entry === "object") {
      const nested = findMessage(entry, depth + 1);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function capText(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > 500 ? `${collapsed.slice(0, 500)}…` : collapsed;
}

/** Extracts upstream error text from a body when present; kept (capped). */
export function upstreamErrorText(bodyText: string): string | undefined {
  const trimmed = bodyText.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const found = findMessage(parsed, 0);
    if (found !== undefined) return capText(found);
  } catch {
    // Not JSON: the plain text itself is the upstream message.
  }
  return capText(trimmed);
}

/**
 * Per-endpoint pacing queue. Calls to the same endpoint start at least
 * `minIntervalMs` apart, in call order; different endpoints proceed in
 * parallel. Failures never jam the queue.
 */
class EndpointPacer {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly nextAllowedAt = new Map<string, number>();

  constructor(
    private readonly minIntervalMs: number,
    private readonly now: () => number,
    private readonly sleep: (ms: number) => Promise<void>,
  ) {}

  schedule<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous.then(async () => {
      const current = this.now();
      const startAt = Math.max(current, this.nextAllowedAt.get(key) ?? 0);
      this.nextAllowedAt.set(key, startAt + this.minIntervalMs);
      const waitMs = startAt - current;
      if (waitMs > 0) await this.sleep(waitMs);
      return fn();
    });
    this.chains.set(
      key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }
}

export class UmbralUpstream implements UpstreamLike {
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly retryTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly pacer: EndpointPacer;
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly rateLimitBlocks = new Map<string, RateLimitBlock>();
  private sentRequests = 0;

  constructor(options: UpstreamOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.sleepFn = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    // Separate retry deadline: 25s at production scale (30s first
    // attempt), scaled proportionally below a smaller injected
    // timeoutMs so tests stay fast while the two stay distinct.
    this.retryTimeoutMs =
      options.retryTimeoutMs ??
      Math.min(
        RETRY_TIMEOUT_MS,
        Math.round(this.timeoutMs * (RETRY_TIMEOUT_MS / REQUEST_TIMEOUT_MS)),
      );
    this.retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
    this.pacer = new EndpointPacer(
      options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS,
      this.now,
      this.sleepFn,
    );
  }

  /** Actual HTTP attempts sent (retries included); shared lookups count once. */
  get requestCount(): number {
    return this.sentRequests;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  async getJson(path: string, query?: QueryParams): Promise<unknown> {
    const urlObject = buildUpstreamUrlObject(path, query);
    const url = urlObject.toString();
    const pacingKey = endpointKey(urlObject.pathname);
    const key = `GET ${url}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = this.fetchWithRetries(url, path, pacingKey);
    this.inFlight.set(key, promise);
    const cleanup = (): void => {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  /**
   * Throws `rate_limit` naming the remaining wait when this
   * endpoint is inside an honoured Retry-After window (expired
   * blocks are cleared). Checked before queueing AND again inside
   * the pacer-scheduled function right before the fetch, so calls
   * queued behind a 429 never go out.
   */
  private throwIfRateLimited(pacingKey: string): void {
    const block = this.rateLimitBlocks.get(pacingKey);
    if (!block) return;
    const remainingMs = block.untilMs - this.now();
    if (remainingMs <= 0) {
      this.rateLimitBlocks.delete(pacingKey);
      return;
    }
    const waitSeconds = Math.ceil(remainingMs / 1000);
    const message = `Umbral Market rate limit exceeded (HTTP 429, retry after ${waitSeconds}s).`;
    throw new UmbralError(
      "rate_limit",
      block.upstreamText ? `${message.slice(0, -1)}: ${block.upstreamText}` : message,
      {
        status: 429,
        retryAfterMs: remainingMs,
        hint: `Wait at least ${waitSeconds}s before repeating this call to the same endpoint; other endpoints are unaffected.`,
      },
    );
  }

  private async fetchWithRetries(url: string, path: string, pacingKey: string): Promise<unknown> {
    let retried = false;

    while (true) {
      this.throwIfRateLimited(pacingKey);
      let outcome: AttemptOutcome;
      try {
        const attemptTimeoutMs = retried ? this.retryTimeoutMs : this.timeoutMs;
        outcome = await this.pacer.schedule(pacingKey, async () => {
          this.throwIfRateLimited(pacingKey);
          return this.attemptFetch(url, path, retried, attemptTimeoutMs);
        });
      } catch (err) {
        const retryable =
          err instanceof UmbralError && (err.code === "timeout" || err.code === "network");
        if (retryable && !retried) {
          retried = true;
          await this.sleepFn(this.retryDelayMs);
          continue;
        }
        throw err;
      }

      if (outcome.status === 429) {
        const retryAfterMs = parseRetryAfterMs(outcome.retryAfterHeader, this.now());
        if (!retried && retryAfterMs !== undefined && retryAfterMs <= MAX_RETRY_AFTER_MS) {
          retried = true;
          await this.sleepFn(retryAfterMs);
          continue;
        }
        const waitText =
          retryAfterMs !== undefined
            ? `retry after ${Math.ceil(retryAfterMs / 1000)}s`
            : "retry after the interval given by Umbral Market";
        const upstreamText = upstreamErrorText(outcome.bodyText);
        if (retryAfterMs !== undefined) {
          const block: RateLimitBlock = {
            untilMs: this.now() + Math.min(retryAfterMs, MAX_RATE_LIMIT_BLOCK_MS),
          };
          if (upstreamText !== undefined) block.upstreamText = upstreamText;
          this.rateLimitBlocks.set(pacingKey, block);
        }
        throw new UmbralError(
          "rate_limit",
          upstreamText
            ? `Umbral Market rate limit exceeded (HTTP 429, ${waitText}): ${upstreamText}`
            : `Umbral Market rate limit exceeded (HTTP 429, ${waitText}).`,
          {
            status: 429,
            retryAfterMs,
            hint:
              retryAfterMs !== undefined
                ? `Wait at least ${Math.ceil(retryAfterMs / 1000)}s before repeating this call to the same endpoint; other endpoints are unaffected.`
                : "Wait before repeating this call to the same endpoint; other endpoints are unaffected.",
          },
        );
      }

      if (outcome.status >= 500 && outcome.status <= 599) {
        const bodyText = outcome.bodyText;
        if (!retried) {
          retried = true;
          await this.sleepFn(this.retryDelayMs);
          continue;
        }
        const upstreamText = upstreamErrorText(bodyText);
        throw new UmbralError(
          "upstream",
          upstreamText
            ? `Umbral Market HTTP ${outcome.status} on ${path}: ${upstreamText}`
            : `Umbral Market returned HTTP ${outcome.status} on ${path}.`,
          { status: outcome.status },
        );
      }

      // Redirects are manual at the transport and refused here, so no
      // secondary outbound request to another origin can ever happen.
      if (outcome.status >= 300 && outcome.status < 400) {
        throw new UmbralError(
          "upstream",
          `Umbral Market redirected the request (HTTP ${outcome.status}) on ${path}; redirects are refused.`,
          { status: outcome.status },
        );
      }

      // A successful answer ignores any Retry-After header entirely.
      const bodyText = outcome.bodyText;

      if (outcome.status >= 200 && outcome.status < 300) {
        try {
          return JSON.parse(bodyText) as unknown;
        } catch {
          throw new UmbralError(
            "upstream",
            `Umbral Market returned a non-JSON response on ${path}.`,
            { status: outcome.status },
          );
        }
      }

      const upstreamText = upstreamErrorText(bodyText);
      if (outcome.status === 404) {
        throw new UmbralError("not_found", upstreamText ?? `Umbral Market HTTP 404 on ${path}.`, {
          status: 404,
          hint: "Check the item or house id; use umbral_search to find item ids by name.",
        });
      }
      if (outcome.status === 400) {
        throw new UmbralError(
          "validation",
          upstreamText
            ? `Umbral Market rejected the request (HTTP 400): ${upstreamText}`
            : `Umbral Market rejected the request (HTTP 400) on ${path}.`,
          {
            status: 400,
            hint: "Check the arguments against the tool description.",
          },
        );
      }
      throw new UmbralError(
        "upstream",
        upstreamText
          ? `Umbral Market HTTP ${outcome.status} on ${path}: ${upstreamText}`
          : `Umbral Market returned HTTP ${outcome.status} on ${path}.`,
        { status: outcome.status },
      );
    }
  }

  private async attemptFetch(
    url: string,
    path: string,
    alreadyRetried = false,
    attemptTimeoutMs: number = this.timeoutMs,
  ): Promise<AttemptOutcome> {
    this.sentRequests += 1;
    const controller = new AbortController();
    let timedOut = false;
    // Race the fetch itself so a transport that ignores the abort signal
    // still times out; the abort also cancels well-behaved transports.
    // The deadline is per attempt: 30s first, a separate 25s retry.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new DOMException("The operation timed out", "TimeoutError"));
      }, attemptTimeoutMs);
    });
    try {
      const fetchPromise = this.fetchImpl(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate, br",
          "User-Agent": USER_AGENT,
        },
        signal: controller.signal,
        // Manual redirects: a 3xx is surfaced and refused by the caller,
        // never silently followed to another origin.
        redirect: "manual",
      });
      const response = await Promise.race([fetchPromise, timeoutPromise]);
      if (response.status === 429) {
        const retryAfterHeader = response.headers.get("retry-after");
        const retryAfterMs = parseRetryAfterMs(retryAfterHeader, this.now());
        const willRetry =
          !alreadyRetried && retryAfterMs !== undefined && retryAfterMs <= MAX_RETRY_AFTER_MS;
        let bodyText = "";
        if (!willRetry) {
          // Final rate_limit: keep the upstream error text when the
          // body arrives quickly, but bound the read to 500 ms so a
          // slow body never delays the rate_limit failure (and never
          // turns it into a timeout).
          let boundTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            bodyText = await Promise.race([
              response.text(),
              new Promise<string>((resolve) => {
                boundTimer = setTimeout(() => resolve(""), RATE_LIMIT_BODY_READ_MS);
              }),
            ]);
          } catch {
            bodyText = "";
          } finally {
            if (boundTimer !== undefined) clearTimeout(boundTimer);
          }
        }
        controller.abort();
        return {
          status: response.status,
          retryAfterHeader,
          bodyText,
        };
      }
      // The same per-attempt deadline covers the body read, success and
      // error bodies alike.
      const bodyText = await Promise.race([response.text(), timeoutPromise]);
      return {
        status: response.status,
        retryAfterHeader: response.headers.get("retry-after"),
        bodyText,
      };
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (timedOut || name === "TimeoutError" || name === "AbortError") {
        throw new UmbralError(
          "timeout",
          `Request to ${path} timed out after ${Math.ceil(attemptTimeoutMs / 1000)}s.`,
          { cause: err },
        );
      }
      throw new UmbralError("network", `Network error calling Umbral Market ${path}.`, {
        cause: err,
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
