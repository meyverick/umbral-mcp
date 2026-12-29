// Injected into the spawned server via `bun --preload` by
// stdio-client.test.ts. Replaces global fetch with a synthetic router:
// every non-Umbral origin is refused, recipes answer immediately, and
// search waits on a gate timer so tests can observe a genuinely
// pending request. Events are appended to UMBRAL_TEST_MARKER_FILE.

import { appendFileSync } from "node:fs";

import { recipesPayload } from "./fixtures.ts";

const markerFile = process.env.UMBRAL_TEST_MARKER_FILE;

function mark(event: string): void {
  if (!markerFile) return;
  try {
    appendFileSync(markerFile, `${event}\n`);
  } catch {
    // Marker telemetry is best-effort test instrumentation.
  }
}

const searchDelayMs = Number(process.env.UMBRAL_TEST_SEARCH_DELAY_MS ?? "15000");

async function fakeFetch(input: string | URL | Request): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith("https://umbralmarket.com/api/forever/v1/")) {
    throw new Error(`refusing non-fixture fetch: ${url}`);
  }
  const parsed = new URL(url);
  if (parsed.pathname.endsWith("/recipes")) {
    mark("fetch:recipes");
    return new Response(JSON.stringify(recipesPayload()), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (parsed.pathname.endsWith("/search")) {
    mark("fetch:search");
    mark("search-pending");
    await new Promise((resolve) => setTimeout(resolve, searchDelayMs));
    return new Response(
      JSON.stringify({
        q: parsed.searchParams.get("q") ?? "",
        items: [
          {
            id: 12809,
            name: "Thorium Bar",
            q: 3,
            url: "https://umbralmarket.com/forever/item/12809",
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  mark(`fetch:other:${parsed.pathname}`);
  throw new Error(`unexpected fixture path ${parsed.pathname}`);
}

globalThis.fetch = Object.assign(fakeFetch, { preconnect: globalThis.fetch.preconnect });
