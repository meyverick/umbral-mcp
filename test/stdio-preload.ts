// Injected into the spawned server via `bun --preload` by
// stdio-client.test.ts. Replaces global fetch with a synthetic router:
// every non-Umbral origin is refused, recipes answer immediately, and
// search waits on a gate timer so tests can observe a genuinely
// pending request. Events are appended to UMBRAL_TEST_MARKER_FILE.

import { appendFileSync } from "node:fs";

import {
  houseHistoryPayload,
  housesPayload,
  itemRow,
  itemsPayload,
  recipesPayload,
} from "./fixtures.ts";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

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
  const itemMatch = /\/item\/(\d+)$/.exec(parsed.pathname);
  const tooltipMatch = /\/item\/(\d+)\/tooltip$/.exec(parsed.pathname);
  const itemHistoryMatch = /\/history\/(\d+)$/.exec(parsed.pathname);
  if (parsed.pathname.endsWith("/houses")) {
    mark("fetch:houses");
    return json(housesPayload());
  }
  if (parsed.pathname.endsWith("/items")) {
    mark("fetch:items");
    return json(
      itemsPayload([
        itemRow({
          id: 12360,
          name: "Arcanite Bar",
          minp: 400000,
          mkt: 420000,
          med: 410000,
          qty: 12,
          sold_per_day: 2,
        }),
        itemRow({
          id: 12809,
          name: "Thorium Bar",
          minp: 1200,
          mkt: 1300,
          med: 1250,
          qty: 40,
          sold_per_day: 2,
        }),
        itemRow({
          id: 250615,
          name: "Thorium Poleaxe",
          minp: 9000,
          mkt: 10000,
          med: 9500,
          qty: 4,
          sold_per_day: 2,
        }),
      ]),
    );
  }
  if (parsed.pathname.endsWith("/history")) {
    mark("fetch:history");
    return json(houseHistoryPayload());
  }
  if (tooltipMatch) {
    mark("fetch:tooltip");
    return json({
      name: "Arcanite Bar",
      q: 3,
      icon: "inv_ingot_08",
      lines: [
        { t: "Arcanite Bar", c: "#ffd100" },
        { k: "hr" },
        { k: "money", t: "Sell Price:", m: 5000 },
      ],
      notes: [],
      price: { minp: 400000, mkt: 420000, qty: 12, ts: 1_700_000_000 },
    });
  }
  if (itemHistoryMatch) {
    mark("fetch:item-history");
    const period = parsed.searchParams.get("period") ?? "7d";
    return json({
      fields: ["ts", "minp", "mkt", "med", "qty"],
      points: [
        [1_700_000_000, 400000, 420000, 410000, 12],
        [1_700_003_600, 410000, 430000, 420000, 10],
      ],
      res: period === "24h" || period === "7d" ? "1h" : "1d",
    });
  }
  if (itemMatch) {
    mark("fetch:item");
    const id = Number(itemMatch[1]);
    return json({
      item: {
        id,
        name: "Arcanite Bar",
        q: 3,
        ilvl: 50,
        req: 50,
        cls: 7,
        sub: 10,
        inv: "Bag",
        icon: "inv_ingot_08",
      },
      prices: [
        {
          set: "B",
          label: "PvE",
          faction: "alliance",
          house: 11,
          bkey: "",
          sfx: "",
          ts: 1_700_000_000,
          scanned: 1_700_000_060,
          minp: 400000,
          mkt: 420000,
          med: 410000,
          qty: 12,
          n: 3,
        },
      ],
      tsm: null,
    });
  }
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
