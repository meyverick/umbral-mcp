import { describe, expect, test } from "bun:test";

import { UmbralError } from "../src/errors.ts";
import { recipesTool } from "../src/tools/recipes.ts";
import { UmbralUpstream } from "../src/upstream.ts";
import { errorOf, FakeUpstream, makeDeps, rowsOf } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

const CONFIGURED = {
  UMBRAL_REGION: "eu",
  UMBRAL_REALM: "pve",
  UMBRAL_FACTION: "alliance",
} as const;

describe("recipes name lookup budget (round2-1)", () => {
  test("hanging /items returns recipe rows with null names within the 3s budget", async () => {
    const client = new FakeUpstream();
    client.itemRows = [itemRow({ id: 12360, name: "Arcanite Bar" })];
    const original = client.getJson.bind(client);
    client.getJson = (path, query) => {
      if (path === "/api/forever/v1/items") {
        // Never settles: no timer handle, just a pending promise.
        return new Promise<never>(() => undefined);
      }
      return original(path, query);
    };
    const deps = makeDeps(client, { ...CONFIGURED });
    const started = Date.now();
    const res = await recipesTool.handler(deps, { reagent: 12360 });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(15_000);
    const rows = rowsOf(res);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.product).toMatchObject({ name: null });
    expect(rows[0]?.materials).toEqual([
      expect.objectContaining({ id: 12360, name: null }),
      expect.objectContaining({ id: 12809, name: null }),
    ]);
  });

  test("budget expiry sets no skip: a listing arriving just after expiry names the next call, with no extra request", async () => {
    const client = new FakeUpstream();
    client.itemRows = [itemRow({ id: 12360, name: "Arcanite Bar" })];
    let itemsRequests = 0;
    const original = client.getJson.bind(client);
    client.getJson = async (path, query) => {
      if (path === "/api/forever/v1/items") {
        itemsRequests += 1;
        // Lands ~200ms after the 3s budget expires.
        await new Promise((r) => setTimeout(r, 3200));
      }
      return original(path, query);
    };
    const deps = makeDeps(client, { ...CONFIGURED });
    const first = await recipesTool.handler(deps, { reagent: 12360 });
    expect(rowsOf(first)[0]?.materials).toEqual([
      expect.objectContaining({ id: 12360, name: null }),
      expect.objectContaining({ id: 12809, name: null }),
    ]);
    // Immediately after expiry (no 30s skip): joins the in-flight
    // fetch / hits the cache it just populated — names arrive.
    const second = await recipesTool.handler(deps, { reagent: 12360 });
    expect(rowsOf(second)[0]?.materials).toEqual([
      expect.objectContaining({ id: 12360, name: "Arcanite Bar" }),
      expect.objectContaining({ id: 12809, name: null }),
    ]);
    expect(itemsRequests).toBe(1);
  });

  test("HTTP 500 on /items: five further calls within 30s send no new /items request", async () => {
    const client = new FakeUpstream();
    client.itemRows = [itemRow({ id: 12360, name: "Arcanite Bar" })];
    let itemsRequests = 0;
    const original = client.getJson.bind(client);
    client.getJson = (path, query) => {
      if (path === "/api/forever/v1/items") {
        itemsRequests += 1;
        return Promise.reject(
          new UmbralError("upstream", "Umbral Market HTTP 500", { status: 500 }),
        );
      }
      return original(path, query);
    };
    let nowMs = 1_700_000_000_000;
    const deps = { ...makeDeps(client, { ...CONFIGURED }), now: () => nowMs };

    const first = await recipesTool.handler(deps, { reagent: 12360 });
    expect(rowsOf(first)).toHaveLength(1);
    expect(rowsOf(first)[0]?.product).toMatchObject({ name: null });
    const afterFirst = itemsRequests;
    expect(afterFirst).toBe(1);

    for (let i = 0; i < 5; i += 1) {
      const res = await recipesTool.handler(deps, { reagent: 12360 });
      expect(rowsOf(res)).toHaveLength(1);
    }
    expect(itemsRequests).toBe(afterFirst);

    // After the 30s skip the lookup is attempted again.
    nowMs += 30_001;
    await recipesTool.handler(deps, { reagent: 12360 });
    expect(itemsRequests).toBe(afterFirst + 1);
  });
});

// ---------------------------------------------------------------------------
// Injected clock/fetch upstream harness (mirrors test/upstream.test.ts).
let nowMsForTest = 0;
const fetchCalls: string[] = [];

function makeUpstream(
  handler: (url: string, index: number) => Promise<Response> | Response,
  opts: { timeoutMs?: number; retryTimeoutMs?: number } = {},
): UmbralUpstream {
  fetchCalls.length = 0;
  nowMsForTest = 1_700_000_000_000;
  return new UmbralUpstream({
    now: () => nowMsForTest,
    sleep: async () => undefined,
    minIntervalMs: 0,
    timeoutMs: opts.timeoutMs,
    retryTimeoutMs: opts.retryTimeoutMs,
    fetchImpl: async (input) => {
      const url = String(input);
      fetchCalls.push(url);
      return handler(url, fetchCalls.length - 1);
    },
  });
}

const advance = (ms: number): void => {
  nowMsForTest += ms;
};

function json(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
}

describe("429 Retry-After honoured per endpoint (round2-2)", () => {
  test("after a long 429, same-endpoint calls fail at once naming remaining wait, with no outbound request", async () => {
    const client = makeUpstream((url) =>
      url.includes("/houses")
        ? new Response(JSON.stringify({ message: "slow down" }), {
            status: 429,
            headers: { "Retry-After": "600" },
          })
        : json({ ok: true }),
    );
    const first = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(first.code).toBe("rate_limit");
    expect(first.message).toContain("600s");
    expect(fetchCalls).toHaveLength(1);

    const second = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(second.code).toBe("rate_limit");
    expect(second.message).toContain("600s");
    expect(fetchCalls).toHaveLength(1);

    advance(300_000);
    const later = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(later.message).toContain("300s");
    expect(fetchCalls).toHaveLength(1);

    // Other endpoints are unaffected.
    expect(await client.getJson("/api/forever/v1/search", { q: "x" })).toEqual({ ok: true });
    expect(fetchCalls.some((u) => u.includes("/search"))).toBe(true);

    // After the wait elapses the same endpoint is tried again.
    advance(300_001);
    const again = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(again.code).toBe("rate_limit");
    expect(fetchCalls.filter((u) => u.includes("/houses"))).toHaveLength(2);
  });

  test("the honoured wait is capped at 1 hour", async () => {
    const client = makeUpstream(
      () => new Response("slow", { status: 429, headers: { "Retry-After": "7200" } }),
    );
    const first = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(first.message).toContain("7200s");
    const blocked = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(blocked.message).toContain("3600s");
    expect(fetchCalls).toHaveLength(1);
    advance(3_600_001);
    await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(fetchCalls).toHaveLength(2);
  });

  test("a successful answer carrying Retry-After does not block later calls", async () => {
    const client = makeUpstream(() => json({ ok: true }, { headers: { "Retry-After": "600" } }));
    expect(await client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({ ok: true });
    expect(await client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({ ok: true });
    expect(fetchCalls).toHaveLength(2);
  });

  test("calls queued on one pacing key behind a 429 never go out (re-check inside the pacer)", async () => {
    const client = makeUpstream((_url, index) =>
      index === 0
        ? new Response(JSON.stringify({ message: "slow down" }), {
            status: 429,
            headers: { "Retry-After": "600" },
          })
        : json({ ok: true }),
    );
    // Four distinct URLs, one pacing key (/search template): all four
    // queue in the pacer before the first answer arrives.
    const settled = await Promise.allSettled([
      client.getJson("/api/forever/v1/search", { q: "a" }),
      client.getJson("/api/forever/v1/search", { q: "b" }),
      client.getJson("/api/forever/v1/search", { q: "c" }),
      client.getJson("/api/forever/v1/search", { q: "d" }),
    ]);
    expect(fetchCalls).toHaveLength(1);
    for (const outcome of settled) {
      expect(outcome.status).toBe("rejected");
      if (outcome.status === "rejected") {
        expect(outcome.reason).toBeInstanceOf(UmbralError);
        expect((outcome.reason as UmbralError).code).toBe("rate_limit");
      }
    }
  });

  test("hint no longer claims identical calls share one request", async () => {
    const client = makeUpstream(
      () => new Response("slow", { status: 429, headers: { "Retry-After": "600" } }),
    );
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.hint ?? "").not.toContain("share one request");
    expect(err.hint ?? "").toContain("600s");
  });
});

describe("separate retry deadline (round2-3)", () => {
  const hangs = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      );
    });
  const delays = (ms: number, body: unknown) => async () => {
    await new Promise((r) => setTimeout(r, ms));
    return json(body);
  };

  test("explicit retryTimeoutMs bounds the retry attempt separately from the first", async () => {
    const client = makeUpstream(
      (url, index) => (index === 0 ? hangs(url) : delays(80, { ok: true })()),
      { timeoutMs: 120, retryTimeoutMs: 40 },
    );
    // Retry would succeed at 80ms under the first attempt's 120ms deadline,
    // but the separate 40ms retry deadline times it out.
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("timeout");
    expect(fetchCalls).toHaveLength(2);
  });

  test("a retry answering within its own deadline succeeds", async () => {
    const client = makeUpstream(
      (url, index) => (index === 0 ? hangs(url) : delays(20, { ok: true })()),
      { timeoutMs: 120, retryTimeoutMs: 80 },
    );
    expect(await client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({ ok: true });
    expect(fetchCalls).toHaveLength(2);
  });

  test("default retry deadline scales below an injected first-attempt timeout", async () => {
    const client = makeUpstream(
      (url, index) => (index === 0 ? hangs(url) : delays(280, { ok: true })()),
      { timeoutMs: 300 },
    );
    // Default retry deadline = min(25s, 300ms * 25/30) = 250ms < 280ms delay.
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("timeout");
    expect(fetchCalls).toHaveLength(2);
  });
});
