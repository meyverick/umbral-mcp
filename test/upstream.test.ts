import { describe, expect, test } from "bun:test";
import { UmbralError } from "../src/errors.ts";
import { buildUpstreamUrl, UmbralUpstream } from "../src/upstream.ts";
import { USER_AGENT, VERSION } from "../src/version.ts";

interface RecordedCall {
  url: string;
  method: string;
  userAgent: string;
  acceptEncoding: string;
  redirect: string;
  atMs: number;
}

class FakeClock {
  private t: number;
  readonly sleeps: number[] = [];

  constructor(start = 1_700_000_000_000) {
    this.t = start;
  }

  now = (): number => this.t;
  sleep = async (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.t += ms;
  };
  advance = (ms: number): void => {
    this.t += ms;
  };
  get value(): number {
    return this.t;
  }
}

type Handler = (
  url: string,
  init: RequestInit | undefined,
  callIndex: number,
) => Promise<Response> | Response;

function makeClient(handler: Handler, opts: { clock?: FakeClock; timeoutMs?: number } = {}) {
  const clock = opts.clock ?? new FakeClock();
  const calls: RecordedCall[] = [];
  const client = new UmbralUpstream({
    now: clock.now,
    sleep: clock.sleep,
    timeoutMs: opts.timeoutMs,
    fetchImpl: async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: input,
        method: init?.method ?? "",
        userAgent: headers["User-Agent"] ?? "",
        acceptEncoding: headers["Accept-Encoding"] ?? "",
        redirect: init?.redirect ?? "",
        atMs: clock.now(),
      });
      return handler(input, init, calls.length - 1);
    },
  });
  return { client, calls, clock };
}

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
}

async function errorOf(promise: Promise<unknown>): Promise<UmbralError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(UmbralError);
    return err as UmbralError;
  }
  throw new Error("expected the promise to reject");
}

describe("request shape", () => {
  test("sends an identified compressed HTTPS GET to the fixed origin", async () => {
    const { client, calls } = makeClient(() => jsonResponse({ ok: true }));
    const out = await client.getJson("/api/forever/v1/houses", { region: "eu" });
    expect(out).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    const call = calls[0] as RecordedCall;
    expect(call.url).toBe("https://umbralmarket.com/api/forever/v1/houses?region=eu");
    expect(call.method).toBe("GET");
    expect(call.userAgent.startsWith(`umbral-mcp/${VERSION}`)).toBe(true);
    expect(call.userAgent).toContain("github.com/meyverick/umbral-mcp");
    expect(USER_AGENT.startsWith(`umbral-mcp/${VERSION}`)).toBe(true);
    expect(call.acceptEncoding).toContain("gzip");
    expect(call.redirect).toBe("manual");
  });

  test("rejects non-API, absolute and traversing paths before any fetch", async () => {
    const { client, calls } = makeClient(() => jsonResponse({ ok: true }));
    for (const bad of [
      "https://evil.example/api/forever/v1/houses",
      "/api/forever/v1/../secret",
      "/other/houses",
      "/api/forever/v1/houses?region=us",
      "//umbralmarket.com/api/forever/v1/houses",
    ]) {
      const err = await errorOf(client.getJson(bad));
      expect(err.code).toBe("validation");
    }
    expect(calls).toHaveLength(0);
    expect(buildUpstreamUrl("/api/forever/v1/item/12360", { region: "eu" })).toBe(
      "https://umbralmarket.com/api/forever/v1/item/12360?region=eu",
    );
  });
});

describe("injected transport", () => {
  test("uses the injected fetch, never the global one", async () => {
    const original = globalThis.fetch;
    let globalCalls = 0;
    globalThis.fetch = Object.assign(
      async (): Promise<never> => {
        globalCalls += 1;
        throw new Error("global fetch must not be used in tests");
      },
      { preconnect: original.preconnect },
    );
    try {
      const { client, calls } = makeClient(() => jsonResponse({ ok: true }));
      expect(await client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({
        ok: true,
      });
      expect(calls).toHaveLength(1);
      expect(globalCalls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("shared in-flight requests", () => {
  test("five simultaneous identical calls share one download", async () => {
    const { client, calls } = makeClient(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return jsonResponse({ shared: true });
    });
    const results = await Promise.all([
      client.getJson("/api/forever/v1/houses", { region: "eu" }),
      client.getJson("/api/forever/v1/houses", { region: "eu" }),
      client.getJson("/api/forever/v1/houses", { region: "eu" }),
      client.getJson("/api/forever/v1/houses", { region: "eu" }),
      client.getJson("/api/forever/v1/houses", { region: "eu" }),
    ]);
    expect(calls).toHaveLength(1);
    for (const result of results) expect(result).toEqual({ shared: true });
    expect(client.inFlightCount).toBe(0);
    expect(client.requestCount).toBe(1);
  });

  test("different lookups are not merged", async () => {
    const { client, calls } = makeClient((url) => jsonResponse({ url }));
    await Promise.all([
      client.getJson("/api/forever/v1/houses", { region: "eu" }),
      client.getJson("/api/forever/v1/houses", { region: "us" }),
    ]);
    expect(calls).toHaveLength(2);
  });
});

describe("per-endpoint pacing", () => {
  test("same endpoint starts are spaced, other endpoints are not blocked", async () => {
    const clock = new FakeClock();
    const { client, calls } = makeClient((url) => jsonResponse({ url }), { clock });
    const t0 = clock.value;
    await client.getJson("/api/forever/v1/houses", { region: "eu" });
    await client.getJson("/api/forever/v1/item/12360", { region: "eu" });
    await client.getJson("/api/forever/v1/houses", { region: "us" });
    await client.getJson("/api/forever/v1/houses", { region: "eu" });
    const times = calls.map((call) => call.atMs - t0);
    expect(times[0]).toBe(0);
    expect(times[1]).toBe(0);
    expect(times[2]).toBe(1000);
    expect(times[3]).toBe(2000);
  });
});

describe("retries and error mapping", () => {
  test("429 with a short Retry-After retries once and succeeds", async () => {
    const clock = new FakeClock();
    const { client, calls } = makeClient(
      (_url, _init, index) =>
        index === 0
          ? new Response("slow", { status: 429, headers: { "Retry-After": "2" } })
          : jsonResponse({ ok: true }),
      { clock },
    );
    expect(await client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(clock.sleeps).toContain(2000);
  });

  test("429 with a long Retry-After fails at once naming the wait", async () => {
    const clock = new FakeClock();
    const { client, calls } = makeClient(
      () => new Response("slow", { status: 429, headers: { "Retry-After": "600" } }),
      { clock },
    );
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("rate_limit");
    expect(err.status).toBe(429);
    expect(err.message).toContain("600");
    expect(calls).toHaveLength(1);
    expect(clock.sleeps).not.toContain(600_000);
  });

  test("long 429 is header-authoritative: a stalled body cannot delay rate_limit", async () => {
    const { client, calls } = makeClient(
      () =>
        new Response(
          new ReadableStream({
            start() {
              // Never enqueues and never closes.
            },
          }),
          { status: 429, headers: { "Retry-After": "600" } },
        ),
      { timeoutMs: 2_000 },
    );
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("rate_limit");
    expect(err.status).toBe(429);
    expect(err.message).toContain("600");
    expect(calls).toHaveLength(1);
  });

  test("429 without Retry-After fails as rate_limit without retrying", async () => {
    const { client, calls } = makeClient(() => new Response("slow", { status: 429 }));
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("rate_limit");
    expect(calls).toHaveLength(1);
  });

  test("Retry-After on a successful answer is ignored", async () => {
    const clock = new FakeClock();
    const { client, calls } = makeClient(
      () => jsonResponse({ ok: true }, { headers: { "Retry-After": "600" } }),
      { clock },
    );
    expect(await client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(clock.sleeps).toEqual([]);
  });

  test("server errors retry once, then keep the upstream text", async () => {
    const flaky = makeClient((_url, _init, index) =>
      index === 0
        ? jsonResponse({ message: "boom upstream" }, { status: 503 })
        : jsonResponse({ ok: true }),
    );
    expect(await flaky.client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({
      ok: true,
    });
    expect(flaky.calls).toHaveLength(2);

    const down = makeClient(() => jsonResponse({ message: "boom upstream" }, { status: 500 }));
    const err = await errorOf(down.client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("upstream");
    expect(err.status).toBe(500);
    expect(err.message).toContain("boom upstream");
    expect(down.calls).toHaveLength(2);
  });

  test("network failures retry once and then map to network", async () => {
    let attempts = 0;
    const recovering = makeClient(() => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("fetch failed");
      return jsonResponse({ ok: true });
    });
    expect(await recovering.client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({
      ok: true,
    });

    const down = makeClient(() => {
      throw new TypeError("fetch failed");
    });
    const err = await errorOf(down.client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("network");
    expect(down.calls).toHaveLength(2);
  });

  test("timeouts retry once and then map to timeout (30s in production)", async () => {
    const { client, calls } = makeClient(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted", "AbortError"));
          });
        }),
      { timeoutMs: 15 },
    );
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("timeout");
    expect(calls).toHaveLength(2);
  });

  test("a transport that ignores the abort signal still times out", async () => {
    const { client, calls } = makeClient(() => new Promise<Response>(() => undefined), {
      timeoutMs: 15,
    });
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("timeout");
    expect(calls).toHaveLength(2);
  });

  test("redirects are refused manually and never followed", async () => {
    const { client, calls } = makeClient(
      () =>
        new Response("see elsewhere", {
          status: 302,
          headers: { Location: "https://evil.example/steal" },
        }),
    );
    const err = await errorOf(client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("upstream");
    expect(err.status).toBe(302);
    expect(err.message).toContain("redirects are refused");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.redirect).toBe("manual");
    expect(calls[0]?.url).toContain("umbralmarket.com");
  });

  test("a body that never completes times out per attempt and retries once", async () => {
    const hanging = () =>
      new Response(
        new ReadableStream({
          start() {
            // Never enqueues and never closes.
          },
        }),
        { status: 200 },
      );
    const recovering = makeClient(
      (_url, _init, index) => (index === 0 ? hanging() : jsonResponse({ ok: true })),
      {
        timeoutMs: 15,
      },
    );
    expect(await recovering.client.getJson("/api/forever/v1/houses", { region: "eu" })).toEqual({
      ok: true,
    });
    expect(recovering.calls).toHaveLength(2);

    const down = makeClient(() => hanging(), { timeoutMs: 15 });
    const err = await errorOf(down.client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("timeout");
    expect(down.calls).toHaveLength(2);
  });

  test("404 keeps the upstream message as not_found with a search hint", async () => {
    const { client, calls } = makeClient(() =>
      jsonResponse({ message: "unknown item" }, { status: 404 }),
    );
    const err = await errorOf(client.getJson("/api/forever/v1/item/999999", { region: "eu" }));
    expect(err.code).toBe("not_found");
    expect(err.status).toBe(404);
    expect(err.message).toContain("unknown item");
    expect(err.hint).toContain("umbral_search");
    expect(calls).toHaveLength(1);
  });

  test("400 maps to validation keeping the upstream text; non-JSON success is upstream", async () => {
    const bad = makeClient(() =>
      jsonResponse({ error: { message: "region is wrong" } }, { status: 400 }),
    );
    const err400 = await errorOf(bad.client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err400.code).toBe("validation");
    expect(err400.message).toContain("region is wrong");

    const html = makeClient(() => new Response("<html>nope</html>", { status: 200 }));
    const errHtml = await errorOf(html.client.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(errHtml.code).toBe("upstream");
    expect(errHtml.message).toContain("non-JSON");
    expect(html.calls).toHaveLength(1);
  });
});
