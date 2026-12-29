import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { SnapshotStore } from "../src/store.ts";
import { compareHousesTool } from "../src/tools/compare-houses.ts";
import { craftCostTool } from "../src/tools/craft-cost.ts";
import { craftingProfitTool } from "../src/tools/crafting-profit.ts";
import { dealsTool } from "../src/tools/deals.ts";
import { houseHistoryTool } from "../src/tools/house-history.ts";
import { houseItemsTool } from "../src/tools/house-items.ts";
import { housesTool } from "../src/tools/houses.ts";
import { itemTool } from "../src/tools/item.ts";
import { itemHistoryTool } from "../src/tools/item-history.ts";
import { marketSummaryTool } from "../src/tools/market-summary.ts";
import { priceCheckTool } from "../src/tools/price-check.ts";
import { queryTool } from "../src/tools/query.ts";
import { recipesTool } from "../src/tools/recipes.ts";
import { schemaTool } from "../src/tools/schema-tool.ts";
import { searchTool } from "../src/tools/search.ts";
import type { ToolDeps } from "../src/tools/shared.ts";
import { shoppingListTool } from "../src/tools/shopping-list.ts";
import { tooltipTool } from "../src/tools/tooltip.ts";
import { trendsTool } from "../src/tools/trends.ts";
import { makeCraftClient, materialsOf } from "./crafting-fixture.ts";
import { BASE, FakeUpstream, FULL_MARKET, makeDeps, rowsOf } from "./fake-upstream.ts";
import { housesPayload, itemRow } from "./fixtures.ts";

type DayValue = [number, number, number, number] | null;

function history15(items: Record<number, DayValue[]>, tsByHouse?: number): Record<string, unknown> {
  return {
    region: "eu",
    house: 11,
    days: Array.from({ length: 15 }, (_, i) => 1_699_920_000 + i * 86_400),
    fields: ["minp", "mkt", "med", "qty"],
    items,
    ts: tsByHouse ?? BASE,
    scanned: (tsByHouse ?? BASE) + 60,
  };
}

describe("mutation: attribution/market/published_at/stale on all 18 tools", () => {
  function compareClient(): FakeUpstream {
    const client = new FakeUpstream();
    client.itemRowsBySetFaction = {
      "B:horde": [
        itemRow({
          id: 501,
          name: "Gap",
          minp: 100,
          mkt: 1000,
          med: 1000,
          qty: 10,
          sold_per_day: 2,
        }),
      ],
      "B:neutral": [
        itemRow({
          id: 501,
          name: "Gap",
          minp: 900,
          mkt: 2000,
          med: 2000,
          qty: 10,
          sold_per_day: 2,
        }),
      ],
    };
    const filled = (v: number): DayValue[] =>
      Array.from({ length: 15 }, () => [v, v, v, 5] as DayValue);
    client.historyByHouse = {
      12: history15({ 501: filled(1000) }),
      13: history15({ 501: filled(2000) }),
    };
    return client;
  }

  interface Entry {
    name: string;
    stale: boolean;
    run: (deps: ToolDeps) => Promise<Record<string, unknown>>;
    fresh?: () => FakeUpstream;
  }
  const craft = () => makeCraftClient();
  const entries: Entry[] = [
    { name: "umbral_houses", stale: true, run: (d) => housesTool.handler(d, { region: "eu" }) },
    {
      name: "umbral_search",
      stale: false,
      run: (d) => searchTool.handler(d, { query: "thorium" }),
    },
    {
      name: "umbral_item",
      stale: true,
      run: (d) => itemTool.handler(d, { item: 12360, region: "eu" }),
    },
    {
      name: "umbral_item_history",
      stale: true,
      run: (d) => itemHistoryTool.handler(d, { item: 12360, ...FULL_MARKET }),
    },
    {
      name: "umbral_tooltip",
      stale: true,
      run: (d) => tooltipTool.handler(d, { item: 12360, ...FULL_MARKET }),
    },
    {
      name: "umbral_house_items",
      stale: true,
      run: (d) => houseItemsTool.handler(d, { ...FULL_MARKET }),
    },
    {
      name: "umbral_house_history",
      stale: true,
      run: (d) => houseHistoryTool.handler(d, { ...FULL_MARKET }),
    },
    { name: "umbral_recipes", stale: false, run: (d) => recipesTool.handler(d, {}) },
    {
      name: "umbral_crafting_profit",
      stale: true,
      fresh: craft,
      run: (d) => craftingProfitTool.handler(d, { ...FULL_MARKET }),
    },
    {
      name: "umbral_craft_cost",
      stale: true,
      fresh: craft,
      run: (d) => craftCostTool.handler(d, { item: 7001, ...FULL_MARKET }),
    },
    {
      name: "umbral_shopping_list",
      stale: true,
      fresh: craft,
      run: (d) => shoppingListTool.handler(d, { items: [{ item: 7001 }], ...FULL_MARKET }),
    },
    {
      name: "umbral_price_check",
      stale: true,
      fresh: craft,
      run: (d) => priceCheckTool.handler(d, { items: [{ item: 7001 }], ...FULL_MARKET }),
    },
    {
      name: "umbral_deals",
      stale: true,
      fresh: craft,
      run: (d) => dealsTool.handler(d, { ...FULL_MARKET }),
    },
    {
      name: "umbral_trends",
      stale: true,
      fresh: craft,
      run: (d) => trendsTool.handler(d, { ...FULL_MARKET }),
    },
    {
      name: "umbral_compare_houses",
      stale: true,
      fresh: compareClient,
      run: (d) => compareHousesTool.handler(d, { region: "eu", realm: "pve", faction: "horde" }),
    },
    {
      name: "umbral_market_summary",
      stale: true,
      fresh: craft,
      run: (d) => marketSummaryTool.handler(d, { ...FULL_MARKET }),
    },
    {
      name: "umbral_query",
      stale: true,
      fresh: craft,
      run: (d) => queryTool.handler(d, { sql: "SELECT 1 AS one", ...FULL_MARKET }),
    },
    { name: "umbral_schema", stale: false, run: (d) => schemaTool.handler(d, {}) },
  ];

  test("every tool result carries attribution, market and published_at; stale where a publish time exists", async () => {
    expect(entries).toHaveLength(18);
    for (const entry of entries) {
      const deps = makeDeps(entry.fresh ? entry.fresh() : new FakeUpstream());
      const res = await entry.run(deps);
      expect(res.attribution, entry.name).toMatchObject({
        text: "Data by Umbral Market",
        url: "https://umbralmarket.com/forever",
      });
      expect("market" in res, entry.name).toBe(true);
      expect("published_at" in res, entry.name).toBe(true);
      if (entry.stale) {
        expect(typeof res.stale, entry.name).toBe("boolean");
      } else {
        // Global tools with no publish time: stale is omitted by design.
        expect(res.published_at, entry.name).toBeNull();
        expect(res, entry.name).not.toHaveProperty("stale");
      }
    }
  });
});

describe("mutation: deals default discount, usual price excludes today, listed-days default 7", () => {
  function makeDealsClient(): FakeUpstream {
    const client = new FakeUpstream();
    const row = (id: number, name: string, minp: number) =>
      itemRow({ id, name, minp, mkt: 1000, med: 1000, qty: 20, sold_per_day: 3 });
    client.itemRows = [
      row(601, "Deal Today", 400),
      row(602, "Deal25", 750),
      row(603, "Listed7", 600),
      row(604, "Listed6", 600),
      // Tight default-30 bracket at usual 1000: 701 is 29.9% below
      // (out by default), 700 is exactly 30% below (in by default).
      row(605, "Just Above", 701),
      row(606, "Just At", 700),
    ];
    const day = (v: number | null): DayValue => (v === null ? null : [v, v, v, 5]);
    const seq = (values: number[]): DayValue[] => values.map(day);
    client.houseHistoryOverride = history15({
      // Previous 14: seven 400s + seven 1000s (median 700); today 100.
      // Including today would move the median to 400.
      601: seq([400, 400, 400, 400, 400, 400, 400, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 100]),
      602: seq(Array(15).fill(1000)),
      // Listed on exactly 7 of the last 14 days (indexes 1..7).
      603: seq([0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 0, 0, 0, 0, 0, 0, 0]).map((v, i) =>
        i === 0 || i >= 8 ? null : v,
      ),
      // Listed on exactly 6 of the last 14 days (indexes 1..6).
      604: seq([0, 1000, 1000, 1000, 1000, 1000, 1000, 0, 0, 0, 0, 0, 0, 0, 0]).map((v, i) =>
        i === 0 || i >= 7 ? null : v,
      ),
      605: seq(Array(15).fill(1000)),
      606: seq(Array(15).fill(1000)),
    });
    return client;
  }

  test("default 30% brackets 25% out and 40% in; usual price is the previous-14 median (700, today excluded)", async () => {
    const deps = makeDeps(makeDealsClient());
    const res = await dealsTool.handler(deps, { ...FULL_MARKET });
    const rows = rowsOf(res);
    expect(rows.map((r) => r.id).sort()).toEqual([601, 603, 606]);
    expect(rows.map((r) => r.id)).not.toContain(605);
    expect(rows.find((r) => r.id === 606)).toMatchObject({
      lowest_price: 700,
      usual_price: 1000,
      discount_percent: 30,
    });
    expect(rows.find((r) => r.id === 601)?.usual_price).toBe(700);
    expect(rows.find((r) => r.id === 603)?.listed_days_last_14).toBe(7);

    const relaxed = await dealsTool.handler(makeDeps(makeDealsClient()), {
      ...FULL_MARKET,
      min_discount: 20,
    });
    expect(rowsOf(relaxed).map((r) => r.id)).toContain(602);
  });

  test("listed 6 days is skipped by default listed-days 7, admitted when relaxed to 0", async () => {
    const deps = makeDeps(makeDealsClient());
    const res = await dealsTool.handler(deps, { ...FULL_MARKET });
    expect((res.skipped as Record<string, number>).thin_listed_days).toBeGreaterThanOrEqual(1);

    const relaxed = await dealsTool.handler(makeDeps(makeDealsClient()), {
      ...FULL_MARKET,
      min_listed_days: 0,
    });
    expect(rowsOf(relaxed).map((r) => r.id)).toContain(604);
  });
});

describe("mutation: ignored filter arguments", () => {
  test("max_material_cost excludes recipes whose materials cost more", async () => {
    const deps = makeDeps(makeCraftClient());
    const base = await craftingProfitTool.handler(deps, { ...FULL_MARKET, limit: 200 });
    const baseSpells = rowsOf(base).map((r) => r.spell);
    expect(baseSpells).toContain(101); // Profit Potion, material cost 2412
    expect(baseSpells).toContain(105); // Yield Cake, material cost 200

    const capped = await craftingProfitTool.handler(makeDeps(makeCraftClient()), {
      ...FULL_MARKET,
      limit: 200,
      max_material_cost: 500,
    });
    const cappedSpells = rowsOf(capped).map((r) => r.spell);
    expect(cappedSpells).toContain(105);
    expect(cappedSpells).not.toContain(101);
  });

  test("max_item_level excludes higher-level listings", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({ id: 201, name: "Low", ilvl: 10 }),
      itemRow({ id: 202, name: "Mid", ilvl: 50 }),
      itemRow({ id: 203, name: "High", ilvl: 80 }),
    ];
    const deps = makeDeps(client);
    const capped = await houseItemsTool.handler(deps, { ...FULL_MARKET, max_item_level: 50 });
    expect(
      rowsOf(capped)
        .map((r) => r.id)
        .sort(),
    ).toEqual([201, 202]);
    const all = await houseItemsTool.handler(makeDeps(client), { ...FULL_MARKET });
    expect(
      rowsOf(all)
        .map((r) => r.id)
        .sort(),
    ).toEqual([201, 202, 203]);
  });

  test("house_history `to` bounds the returned days", async () => {
    const deps = makeDeps(new FakeUpstream());
    const all = await houseHistoryTool.handler(deps, { ...FULL_MARKET });
    expect(all.days).toHaveLength(2);
    const bounded = await houseHistoryTool.handler(makeDeps(new FakeUpstream()), {
      ...FULL_MARKET,
      to: "2023-11-14",
    });
    expect(bounded.days).toEqual([{ date: "2023-11-14", ts: 1_699_920_000 }]);
    for (const row of rowsOf(bounded)) {
      expect(row.values).toHaveLength(1);
    }
  });
});

describe("mutation: price_check vendor-vs-house choice and cooldown buying", () => {
  test("vendor wins only when cheaper; a cheaper house price is chosen over the vendor", async () => {
    const client = makeCraftClient();
    // Salt (4289) has a vendor bundle price of 50; list it at 10 in the house.
    client.itemRows.push(
      itemRow({ id: 4289, name: "Salt", minp: 10, mkt: 10, med: 10, qty: 20, sold_per_day: 2 }),
    );
    const deps = makeDeps(client);
    const res = await priceCheckTool.handler(deps, {
      items: [
        { item: 3371, quantity: 3 },
        { item: 4289, quantity: 2 },
      ],
      ...FULL_MARKET,
    });
    const byId = new Map(rowsOf(res).map((r) => [r.id, r]));
    expect(byId.get(3371)).toMatchObject({ source: "vendor", total: 12 });
    expect(byId.get(4289)).toMatchObject({ source: "buy", unit_price: 10, total: 20 });
  });

  test("cooldown material is bought even though crafting it would be cheaper", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftCostTool.handler(deps, { item: 7011, ...FULL_MARKET });
    expect(materialsOf(res)[0]).toMatchObject({
      id: 14342,
      source: "buy",
      unit_price: 8000,
      cost: 8000,
    });
  });
});

describe("mutation: store intervals (5-minute houses check, 24h recipes)", () => {
  function makeCountingStore() {
    let now = BASE * 1000;
    const counts = { houses: 0, recipes: 0 };
    const client = {
      async getJson(path: string) {
        if (path === "/api/forever/v1/houses") {
          counts.houses += 1;
          return housesPayload(BASE);
        }
        if (path === "/api/forever/v1/recipes") {
          counts.recipes += 1;
          return { professions: {}, recipes: [] };
        }
        throw new Error(`unexpected ${path}`);
      },
    };
    const store = new SnapshotStore({ client, now: () => now });
    return {
      store,
      counts,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  test("houses are rechecked at exactly 5 minutes, not sooner or later", async () => {
    const h = makeCountingStore();
    await h.store.getHouses("eu");
    expect(h.counts.houses).toBe(1);
    h.advance(299_000);
    await h.store.getHouses("eu");
    expect(h.counts.houses).toBe(1);
    h.advance(1_000);
    await h.store.getHouses("eu");
    expect(h.counts.houses).toBe(2);
  });

  test("recipes are reused for exactly 24 hours, not sooner or later", async () => {
    const h = makeCountingStore();
    await h.store.getRecipes();
    expect(h.counts.recipes).toBe(1);
    h.advance(24 * 3600 * 1000 - 1000);
    await h.store.getRecipes();
    expect(h.counts.recipes).toBe(1);
    h.advance(1_000);
    await h.store.getRecipes();
    expect(h.counts.recipes).toBe(2);
  });
});

describe("mutation: region-wide sales note on deals/trends/summary", () => {
  test("all three results label sales figures region-wide", async () => {
    const deals = await dealsTool.handler(makeDeps(makeCraftClient()), { ...FULL_MARKET });
    expect(deals.notes).toContain("Sales per day figures are region-wide estimates.");
    const trends = await trendsTool.handler(makeDeps(makeCraftClient()), { ...FULL_MARKET });
    expect(trends.notes).toContain("Sales per day figures are region-wide estimates.");
    const summary = await marketSummaryTool.handler(makeDeps(makeCraftClient()), {
      ...FULL_MARKET,
    });
    expect(summary.notes).toContain("Sales per day figures are region-wide estimates.");
  });
});

describe("mutation: a whole stdio session writes nothing to disk", () => {
  function listAll(dir: string): string[] {
    const out: string[] = [];
    const walk = (current: string, prefix: string): void => {
      for (const name of readdirSync(current, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${name.name}` : name.name;
        out.push(rel);
        if (name.isDirectory()) walk(join(current, name.name), rel);
      }
    };
    walk(dir, "");
    return out.sort();
  }

  test("fresh cwd and TEMP stay empty across connect, list and calls; marker dir excluded", async () => {
    const base = mkdtempSync(join(tmpdir(), "umbral-nodisk-"));
    const cwd = join(base, "cwd");
    const temp = join(base, "temp");
    const markerDir = join(base, "marker");
    mkdirSync(cwd);
    mkdirSync(temp);
    mkdirSync(markerDir);
    const marker = join(markerDir, "markers.log");
    const beforeCwd = listAll(cwd);
    const beforeTemp = listAll(temp);

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (
        value !== undefined &&
        key !== "UMBRAL_REGION" &&
        key !== "UMBRAL_REALM" &&
        key !== "UMBRAL_FACTION"
      ) {
        env[key] = value;
      }
    }
    env.TEMP = temp;
    env.TMP = temp;
    env.TMPDIR = temp;
    env.UMBRAL_TEST_MARKER_FILE = marker;
    env.UMBRAL_TEST_SEARCH_DELAY_MS = "0";

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        "--preload",
        join(import.meta.dir, "stdio-preload.ts"),
        join(import.meta.dir, "..", "src", "main.ts"),
      ],
      cwd,
      env,
    });
    const client = new Client({ name: "umbral-nodisk-test", version: "0.0.1" });
    try {
      await client.connect(transport);
      const listed = await client.listTools();
      expect(listed.tools).toHaveLength(18);
      const recipes = await client.callTool({ name: "umbral_recipes", arguments: {} });
      expect(recipes.isError).not.toBe(true);
      const search = await client.callTool({
        name: "umbral_search",
        arguments: { query: "thorium" },
      });
      expect(search.isError).not.toBe(true);
      // Whole-session coverage: every market-backed tool family plus
      // umbral_query, whose GROUP BY + ORDER BY runs in the spawned
      // query child. Any disk write by the server (or that child)
      // into cwd/TEMP fails the before/after comparison below.
      const market = { region: "eu", realm: "pve", faction: "alliance" };
      const calls: Array<[string, Record<string, unknown>]> = [
        ["umbral_houses", { region: "eu" }],
        ["umbral_house_items", { ...market }],
        ["umbral_house_history", { ...market }],
        ["umbral_item", { item: 12360, region: "eu" }],
        ["umbral_item_history", { item: 12360, ...market }],
        ["umbral_tooltip", { item: 12360, ...market }],
        ["umbral_deals", { ...market }],
        ["umbral_craft_cost", { item: 250615, ...market }],
        ["umbral_shopping_list", { items: [{ item: 250615, quantity: 1 }], ...market }],
        ["umbral_price_check", { items: [{ item: 12360, quantity: 1 }], ...market }],
        ["umbral_crafting_profit", { ...market }],
        ["umbral_trends", { ...market }],
        ["umbral_market_summary", { ...market }],
        ["umbral_compare_houses", { ...market }],
        [
          "umbral_query",
          {
            sql: "SELECT item_id, COUNT(*) AS days_listed FROM history GROUP BY item_id ORDER BY days_listed DESC",
            ...market,
          },
        ],
      ];
      for (const [name, args] of calls) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError, name).not.toBe(true);
      }
      // The preload proves the session really ran (marker dir is
      // outside the compared cwd/TEMP trees).
      expect(existsSync(marker)).toBe(true);
      const markerText = readFileSync(marker, "utf8");
      expect(markerText).toContain("fetch:houses");
      expect(markerText).toContain("fetch:items");
      expect(markerText).toContain("fetch:history");
      expect(markerText).toContain("fetch:item");
    } finally {
      await transport.close().catch(() => {});
      expect(listAll(cwd)).toEqual(beforeCwd);
      expect(listAll(temp)).toEqual(beforeTemp);
      rmSync(base, { recursive: true, force: true });
    }
  });
});
