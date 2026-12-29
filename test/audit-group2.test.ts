import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { UmbralError } from "../src/errors.ts";
import { parseHouseItemsResponse } from "../src/parse.ts";
import { createServer } from "../src/server.ts";
import { SnapshotStore } from "../src/store.ts";
import { compareHousesTool } from "../src/tools/compare-houses.ts";
import { dealsTool } from "../src/tools/deals.ts";
import { itemTool } from "../src/tools/item.ts";
import { itemHistoryTool } from "../src/tools/item-history.ts";
import { priceCheckTool } from "../src/tools/price-check.ts";
import { queryTool } from "../src/tools/query.ts";
import { recipesTool } from "../src/tools/recipes.ts";
import { ToolCancelledError } from "../src/tools/register.ts";
import { searchTool } from "../src/tools/search.ts";
import { shoppingListTool } from "../src/tools/shopping-list.ts";
import { UmbralUpstream } from "../src/upstream.ts";
import { recipeRow } from "./crafting-fixture.ts";
import { BASE, errorOf, FakeUpstream, FULL_MARKET, makeDeps, rowsOf } from "./fake-upstream.ts";
import { housesPayload, ITEM_FIELDS, itemRow } from "./fixtures.ts";

describe("W6 shopping list pages every section", () => {
  test("200 products page with a shared offset instead of failing the payload cap", async () => {
    const client = new FakeUpstream();
    const longName = "Widget-".repeat(40);
    client.itemRows = [
      itemRow({ id: 7004, name: "Raw", minp: 1, mkt: 1, med: 1, qty: 100000, sold_per_day: 2 }),
      ...Array.from({ length: 200 }, (_, i) =>
        itemRow({
          id: 9000 + i,
          name: `${longName}${i}`,
          minp: 100,
          mkt: 100,
          med: 100,
          qty: 5,
          sold_per_day: 2,
        }),
      ),
    ];
    client.recipesOverride = Array.from({ length: 200 }, (_, i) =>
      recipeRow({
        spell: 5000 + i,
        name: `Widget ${i}`,
        product: 9000 + i,
        reagents: [[7004, 1]],
      }),
    );
    const deps = makeDeps(client);
    const seen: number[] = [];
    let offset: number | null = 0;
    let guard = 0;
    let firstTotal: unknown;
    while (offset !== null && guard < 30) {
      guard += 1;
      const res = await shoppingListTool.handler(deps, {
        items: Array.from({ length: 200 }, (_, i) => ({ item: 9000 + i, quantity: 1 })),
        ...FULL_MARKET,
        limit: 200,
        offset,
      });
      expect(JSON.stringify(res).length).toBeLessThanOrEqual(60_000);
      if (guard === 1) {
        firstTotal = res.total_cost;
        expect(res.truncated).toBe(true);
        expect(res.products_page).toMatchObject({ total: 200 });
        expect(res.materials_page).toMatchObject({ total: 1 });
      }
      // Totals cover the whole list on every page.
      expect(res.total_cost).toBe(firstTotal);
      for (const p of res.products as Array<Record<string, unknown>>) seen.push(p.id as number);
      offset = (res.products_page as Record<string, unknown>).next_offset as number | null;
    }
    expect(firstTotal).toBe(200);
    expect(seen).toEqual(Array.from({ length: 200 }, (_, i) => 9000 + i));
    expect(new Set(seen).size).toBe(200);
  });
});

describe("S1 failed /houses retention", () => {
  function makeStore(error: () => unknown) {
    let now = BASE * 1000;
    let calls = 0;
    let healthy = false;
    const client = {
      async getJson(path: string) {
        if (path !== "/api/forever/v1/houses") throw new Error("unexpected");
        calls += 1;
        if (!healthy) throw error();
        return housesPayload(BASE);
      },
    };
    const store = new SnapshotStore({ client, now: () => now });
    return {
      store,
      advance: (ms: number) => {
        now += ms;
      },
      calls: () => calls,
      heal: () => {
        healthy = true;
      },
    };
  }

  test("a plain failure is retained 30 s, then a fresh check runs", async () => {
    const h = makeStore(() => new UmbralError("upstream", "boom"));
    await errorOf(h.store.getHouses("eu"));
    expect(h.calls()).toBe(1);
    h.advance(29_000);
    await errorOf(h.store.getHouses("eu"));
    expect(h.calls()).toBe(1);
    h.advance(2_000);
    await errorOf(h.store.getHouses("eu"));
    expect(h.calls()).toBe(2);
  });

  test("a Retry-After longer than 30 s extends retention (capped at 5 min)", async () => {
    const h = makeStore(
      () => new UmbralError("rate_limit", "slow", { status: 429, retryAfterMs: 600_000 }),
    );
    await errorOf(h.store.getHouses("eu"));
    h.advance(60_000);
    await errorOf(h.store.getHouses("eu"));
    expect(h.calls()).toBe(1);
    // Capped at 5 min, not the full 10 min Retry-After.
    h.advance(241_000);
    await errorOf(h.store.getHouses("eu"));
    expect(h.calls()).toBe(2);
  });

  test("a successful check stays cached for the full interval", async () => {
    const h = makeStore(() => new UmbralError("upstream", "boom"));
    h.heal();
    await h.store.getHouses("eu");
    h.advance(60_000);
    await h.store.getHouses("eu");
    expect(h.calls()).toBe(1);
  });
});

describe("S2 unknown arguments", () => {
  test("top-level unknown argument names it and the accepted arguments, with no upstream call", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const err = await errorOf(searchTool.handler(deps, { query: "x", bogus: 1 }));
    expect(err.code).toBe("validation");
    expect(err.message).toContain("bogus");
    expect(err.message).toContain("query");
    expect(client.calls).toEqual([]);
  });

  test("unknown keys inside items[] and price_overrides[] are rejected naming the accepted ones", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const nested = await errorOf(
      priceCheckTool.handler(deps, {
        items: [{ item: 7001, wat: 2 }],
        ...FULL_MARKET,
      }),
    );
    expect(nested.code).toBe("validation");
    expect(nested.message).toContain("items[0].wat");
    expect(nested.message).toContain("quantity");

    const override = await errorOf(
      priceCheckTool.handler(deps, {
        items: [{ item: 7001 }],
        price_overrides: [{ item: 7001, price: 5, nope: 1 }],
        ...FULL_MARKET,
      }),
    );
    expect(override.code).toBe("validation");
    expect(override.message).toContain("price_overrides[0].nope");
    expect(override.message).toContain("price");
    expect(client.calls).toEqual([]);
  });

  test("every advertised JSON schema carries additionalProperties:false (also nested)", async () => {
    const deps = makeDeps(new FakeUpstream(), {
      UMBRAL_REGION: "eu",
      UMBRAL_REALM: "pve",
      UMBRAL_FACTION: "alliance",
    });
    const server = createServer(deps);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "umbral-test", version: "0.0.1" });
    await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);
    try {
      const listed = await mcpClient.listTools();
      expect(listed.tools).toHaveLength(18);
      for (const tool of listed.tools) {
        expect((tool.inputSchema as Record<string, unknown>).additionalProperties).toBe(false);
      }
      const shopping = listed.tools.find((t) => t.name === "umbral_shopping_list");
      const props = shopping?.inputSchema.properties as Record<string, Record<string, unknown>>;
      const itemsSchema = props.items as Record<string, Record<string, unknown>>;
      expect((itemsSchema.items as Record<string, unknown>).additionalProperties).toBe(false);
      const overrides = props.price_overrides as Record<string, Record<string, unknown>>;
      expect((overrides.items as Record<string, unknown>).additionalProperties).toBe(false);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});

describe("S3/S5 item sales label and history order", () => {
  test("umbral_item labels its sales block region-wide", async () => {
    const client = new FakeUpstream();
    client.itemTsm = {
      sold_per_day: 2.5,
      sale_rate: 0.4,
      avg_sale: 10,
      market: 20,
      historical: 30,
      ts: BASE,
    };
    const deps = makeDeps(client);
    const res = await itemTool.handler(deps, { item: 12360, region: "eu" });
    expect(res.tsm).toMatchObject({ sales_scope: "region-wide estimates" });
  });

  test("umbral_item_history returns newest first regardless of upstream order and states order", async () => {
    const client = new FakeUpstream();
    client.itemHistoryPoints = [
      [BASE, 100, 100, 100, 1],
      [BASE + 7200, 300, 300, 300, 3],
      [BASE + 3600, 200, 200, 200, 2],
    ];
    const deps = makeDeps(client);
    const res = await itemHistoryTool.handler(deps, { item: 12360, ...FULL_MARKET, period: "24h" });
    expect(res.order).toBe("newest_first");
    expect(rowsOf(res).map((r) => r.ts)).toEqual([BASE + 7200, BASE + 3600, BASE]);
  });
});

describe("S4 long 429 keeps upstream text with retryAfterMs", () => {
  test("a fast 429 body is kept on the rate_limit error", async () => {
    const upstream = new UmbralUpstream({
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: "slow down dude" }), {
          status: 429,
          headers: { "Retry-After": "600" },
        }),
      minIntervalMs: 0,
      sleep: async () => {},
    });
    const err = await errorOf(upstream.getJson("/api/forever/v1/houses", { region: "eu" }));
    expect(err.code).toBe("rate_limit");
    expect(err.message).toContain("slow down dude");
    expect(err.retryAfterMs).toBe(600_000);
  });
});

describe("S6 recipe row names", () => {
  function makeNamedClient(): FakeUpstream {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({ id: 12360, name: "Arcanite Bar" }),
      itemRow({ id: 12809, name: "Thorium Bar" }),
      itemRow({ id: 4499, name: "Manual of Evasion" }),
      itemRow({ id: 250615, name: "Thorium Poleaxe" }),
    ];
    client.recipesOverride = [
      recipeRow({
        spell: 19521,
        name: "Thorium Poleaxe",
        profession: "blacksmithing",
        product: 250615,
        reagents: [
          [3371, 1],
          [12360, 4],
        ],
        taught_by: [4499],
      }),
    ];
    return client;
  }

  test("with a configured market, names come from the house listings plus vendor names", async () => {
    const client = makeNamedClient();
    const deps = makeDeps(client, {
      UMBRAL_REGION: "eu",
      UMBRAL_REALM: "pve",
      UMBRAL_FACTION: "alliance",
    });
    const res = await recipesTool.handler(deps, { product: 250615 });
    const row = rowsOf(res)[0] as Record<string, unknown>;
    expect(row.product).toMatchObject({ id: 250615, name: "Thorium Poleaxe" });
    expect(row.materials).toEqual([
      expect.objectContaining({ id: 3371, name: "Empty Vial" }),
      expect.objectContaining({ id: 12360, name: "Arcanite Bar" }),
    ]);
    expect(row.taught_by).toEqual([
      expect.objectContaining({ id: 4499, name: "Manual of Evasion" }),
    ]);
  });

  test("unconfigured: names are null but recipes still answer with no market", async () => {
    const deps = makeDeps(makeNamedClient());
    const res = await recipesTool.handler(deps, { product: 250615 });
    const row = rowsOf(res)[0] as Record<string, unknown>;
    expect(row.product).toMatchObject({ name: null });
    expect(row.materials).toEqual([
      expect.objectContaining({ name: null }),
      expect.objectContaining({ name: null }),
    ]);
  });

  test("a failing listings fetch degrades to null names, not an error", async () => {
    const client = makeNamedClient();
    const original = client.getJson.bind(client);
    client.getJson = async (path, query) => {
      if (path === "/api/forever/v1/items") throw new UmbralError("upstream", "items boom");
      return original(path, query);
    };
    const deps = makeDeps(client, {
      UMBRAL_REGION: "eu",
      UMBRAL_REALM: "pve",
      UMBRAL_FACTION: "alliance",
    });
    const res = await recipesTool.handler(deps, { product: 250615 });
    const row = rowsOf(res)[0] as Record<string, unknown>;
    expect(row.product).toMatchObject({ name: null });
  });

  test("cancellation still propagates instead of degrading to null names", async () => {
    const deps = makeDeps(makeNamedClient(), {
      UMBRAL_REGION: "eu",
      UMBRAL_REALM: "pve",
      UMBRAL_FACTION: "alliance",
    });
    const controller = new AbortController();
    controller.abort();
    let caught: unknown;
    try {
      await recipesTool.handler(deps, { product: 250615 }, controller.signal);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ToolCancelledError);
  });
});

describe("S7 oldest publish time across mixed snapshots", () => {
  function makeDealsClient(): FakeUpstream {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({
        id: 601,
        name: "Deal X",
        minp: 600,
        mkt: 1000,
        med: 950,
        qty: 20,
        sold_per_day: 3,
      }),
    ];
    type DayValue = [number, number, number, number];
    const filled = Array.from({ length: 14 }, () => [1000, 1000, 1000, 5] as DayValue);
    client.houseHistoryOverride = {
      region: "eu",
      house: 11,
      days: Array.from({ length: 15 }, (_, i) => 1_699_920_000 + i * 86_400),
      fields: ["minp", "mkt", "med", "qty"],
      items: { "601": [...filled, [600, 600, 600, 5] as DayValue] },
      ts: BASE - 14_400,
      scanned: BASE - 14_400 + 60,
    };
    return client;
  }

  test("deals reports the oldest of listings/history publish times and its stale flag", async () => {
    const client = makeDealsClient();
    client.itemsUpdated = BASE - 3600; // listings 1 h old: not stale
    client.historyUpdated = BASE - 14_400; // history 4 h old: stale
    const deps = makeDeps(client);
    const res = await dealsTool.handler(deps, { ...FULL_MARKET });
    expect(res.published_at_unix).toBe(BASE - 14_400);
    expect(res.stale).toBe(true);
    expect(rowsOf(res)).toHaveLength(1);
  });

  test("query reports the oldest mixed publish time too", async () => {
    const client = makeDealsClient();
    client.itemsUpdated = BASE - 3600;
    client.historyUpdated = BASE - 14_400;
    const deps = makeDeps(client);
    const res = await queryTool.handler(deps, { sql: "SELECT 1 AS one", ...FULL_MARKET });
    expect(res.published_at_unix).toBe(BASE - 14_400);
    expect(res.stale).toBe(true);
  });
});

describe("S8 required sales columns", () => {
  test("a missing sold_per_day column fails upstream naming it; null values are allowed", async () => {
    const drop = (field: string) => {
      const fields: string[] = [...ITEM_FIELDS];
      const index = fields.indexOf(field);
      fields.splice(index, 1);
      const row = itemRow() as unknown[];
      row.splice(index, 1);
      return { fields, rows: [row], ts: BASE };
    };
    const err = await errorOf(
      Promise.resolve().then(() => parseHouseItemsResponse(drop("sold_per_day"))),
    );
    expect(err.code).toBe("upstream");
    expect(err.message).toContain("sold_per_day");

    for (const field of ["chg24", "sale_rate", "avg_sale"]) {
      const thrown = await errorOf(
        Promise.resolve().then(() => parseHouseItemsResponse(drop(field))),
      );
      expect(thrown.code).toBe("upstream");
      expect(thrown.message).toContain(field);
    }

    const ok = parseHouseItemsResponse({
      fields: [...ITEM_FIELDS],
      rows: [itemRow({ chg24: null, sold_per_day: null, sale_rate: null, avg_sale: null })],
      ts: BASE,
    });
    expect(ok.rows[0]?.soldPerDay).toBeNull();
    expect(ok.rows[0]?.change24Percent).toBeNull();
  });
});

describe("S7 compare_houses per-house publish times", () => {
  test("each house reports its own oldest publish time and stale flag; top level is the oldest overall", async () => {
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
    client.itemsUpdated = BASE - 3600;
    const payload = (mkt: number, ts: number) => ({
      region: "eu",
      house: 11,
      days: Array.from({ length: 15 }, (_, i) => 1_699_920_000 + i * 86_400),
      fields: ["minp", "mkt", "med", "qty"],
      items: { "501": Array.from({ length: 15 }, () => [mkt, mkt, mkt, 5]) },
      ts,
      scanned: ts + 60,
    });
    client.historyByHouse = {
      12: payload(1000, BASE - 14_400),
      13: payload(2000, BASE - 1800),
    };
    const deps = makeDeps(client);
    const res = await compareHousesTool.handler(deps, {
      region: "eu",
      realm: "pve",
      faction: "horde",
    });
    const houses = res.houses as Record<string, Record<string, unknown>>;
    expect(houses.chosen).toMatchObject({ published_at_unix: BASE - 14_400, stale: true });
    expect(houses.chosen?.published_at).toBeTypeOf("string");
    expect(houses.compare).toMatchObject({ published_at_unix: BASE - 3600, stale: false });
    expect(res.published_at_unix).toBe(BASE - 14_400);
    expect(res.stale).toBe(true);
  });
});
