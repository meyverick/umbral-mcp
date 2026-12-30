import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer, TOOL_NAMES } from "../src/server.ts";
import { houseHistoryTool } from "../src/tools/house-history.ts";
import { houseItemsTool } from "../src/tools/house-items.ts";
import { housesTool } from "../src/tools/houses.ts";
import { itemTool } from "../src/tools/item.ts";
import { itemHistoryTool } from "../src/tools/item-history.ts";
import { runWithCancellation, ToolCancelledError } from "../src/tools/register.ts";
import { searchTool } from "../src/tools/search.ts";
import { tooltipTool } from "../src/tools/tooltip.ts";
import {
  BASE,
  errorOf,
  FakeUpstream,
  FULL_MARKET,
  makeDeps,
  mulberry32,
  NOW,
  pageOf,
  rowsOf,
} from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

describe("umbral_houses", () => {
  test("lists every realm type with house ids, counts, publish time and the reserved set", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const res = await housesTool.handler(deps, { region: "eu" });
    expect(res.region).toBe("eu");
    expect(res.market).toEqual({ region: "eu" });
    expect(res.default_set).toBe("B");
    expect(res.published_at_unix).toBe(BASE);
    expect(res.stale).toBe(false);
    const sets = res.sets as Array<Record<string, unknown>>;
    expect(sets).toHaveLength(5);
    const pve = sets.find((s) => s.realm === "normal") as Record<string, unknown>;
    const houses = pve.houses as Record<string, Record<string, unknown>>;
    expect(houses.alliance).toEqual({ house_id: 11, listings: 100, n_items: 50 });
    expect(houses.neutral?.house_id).toBe(13);
    const reserved = sets.find((s) => s.set === "C") as Record<string, unknown>;
    expect(reserved.realm).toBeNull();
    expect(reserved.empty).toBe(true);
  });

  test("uses configured region and flags stale data", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client, { UMBRAL_REGION: "eu" }, NOW + 4 * 3600 * 1000);
    const res = await housesTool.handler(deps, {});
    expect(res.region).toBe("eu");
    expect(res.stale).toBe(true);
  });

  test("missing region fails market_not_set before any upstream call", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const err = await errorOf(housesTool.handler(deps, {}));
    expect(err.code).toBe("market_not_set");
    expect(err.message).toContain("UMBRAL_REGION");
    expect(client.calls).toEqual([]);
  });
});

describe("umbral_search", () => {
  test("finds by part of a name with page links and a global market scope", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const res = await searchTool.handler(deps, { query: "thorium" });
    expect(res.market).toBe("global");
    expect(res.published_at).toBeNull();
    expect(res).not.toHaveProperty("stale");
    const items = res.items as Array<Record<string, unknown>>;
    expect(items.map((i) => i.id)).toEqual([12809, 12810]);
    expect(items[0]?.url).toBe("https://umbralmarket.com/forever/item/12809");
  });

  test("defaults to 20 and caps at 50 with a validation error naming the maximum", async () => {
    const client = new FakeUpstream();
    client.searchItems = Array.from({ length: 60 }, (_, i) => ({
      id: 5000 + i,
      name: `Widget ${i}`,
      q: 1,
    }));
    const deps = makeDeps(client);
    const res = await searchTool.handler(deps, { query: "widget" });
    expect(res.items).toHaveLength(20);
    const err = await errorOf(searchTool.handler(deps, { query: "widget", limit: 51 }));
    expect(err.code).toBe("validation");
    expect(err.message).toContain("50");
    const missing = await errorOf(searchTool.handler(deps, {}));
    expect(missing.code).toBe("validation");
    expect(missing.message).toContain("query");
  });

  test("a 1-character query is validation before any upstream call, and the schema says minLength 2", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const err = await errorOf(searchTool.handler(deps, { query: "a" }));
    expect(err.code).toBe("validation");
    expect(err.message).toContain("at least 2");
    expect(client.calls).toEqual([]);
    expect(searchTool.jsonSchema.properties.query).toMatchObject({ minLength: 2 });
    expect(searchTool.description).toContain("at least 2 characters");
  });
});

describe("umbral_item", () => {
  test("returns one row per variant with exact money text and stable nulls", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const res = await itemTool.handler(deps, { item: 12360, region: "eu" });
    expect(res.market).toEqual({ region: "eu" });
    const prices = res.prices as Array<Record<string, unknown>>;
    expect(prices).toHaveLength(2);
    expect(prices[0]?.bkey).toBe("");
    expect(prices[0]?.house_id).toBe(11);
    expect(prices[1]?.bkey).toBe("bonus-1");
    expect(prices[1]?.sfx).toBe("of the Bear");
    expect(prices[1]?.min_price).toBe(123456);
    expect(prices[1]?.min_price_text).toBe("12g 34s 56c");
    expect(prices[1]?.market_value).toBeNull();
    expect(prices[1]?.market_value_text).toBeNull();
    expect(res.tsm).toBeNull();
    const item = res.item as Record<string, unknown>;
    expect(item.url).toBe("https://umbralmarket.com/forever/item/12360");
  });

  test("includes TSM sales figures when present", async () => {
    const client = new FakeUpstream();
    client.itemTsm = {
      sold_per_day: 2.5,
      sale_rate: 0.4,
      avg_sale: 415000,
      market: 420000,
      historical: 400000,
      ts: BASE,
    };
    const deps = makeDeps(client);
    const res = await itemTool.handler(deps, { item: 12360, region: "eu" });
    const tsm = res.tsm as Record<string, unknown>;
    expect(tsm.sold_per_day).toBe(2.5);
    expect(tsm.market).toBe(420000);
    expect(tsm.market_text).toBe("42g 0s 0c");
  });

  test("resolves an exact name, and refuses ambiguous or unknown names", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const res = await itemTool.handler(deps, { item: "arcanite bar", region: "eu" });
    expect((res.item as Record<string, unknown>).id).toBe(12360);
    expect(client.exact("/api/forever/v1/item/12360?region=eu")).toBe(1);

    client.searchItems = [
      { id: 1, name: "Twin Blade", q: 3 },
      { id: 2, name: "Twin Blade", q: 3 },
    ];
    const ambiguous = await errorOf(itemTool.handler(deps, { item: "twin blade", region: "eu" }));
    expect(ambiguous.code).toBe("ambiguous_item");
    expect(ambiguous.candidates?.map((c) => c.id)).toEqual([1, 2]);

    const unknown = await errorOf(itemTool.handler(deps, { item: "zzzz", region: "eu" }));
    expect(unknown.code).toBe("not_found");
    expect(unknown.hint).toContain("umbral_search");
  });

  test("a 1-character item name fails validation before any search call", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const err = await errorOf(itemTool.handler(deps, { item: "a", region: "eu" }));
    expect(err.code).toBe("validation");
    expect(err.message).toContain("at least 2");
    expect(client.calls).toEqual([]);
  });

  test("missing region fails before any upstream call", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const err = await errorOf(itemTool.handler(deps, { item: 12360 }));
    expect(err.code).toBe("market_not_set");
    expect(client.calls).toEqual([]);
  });
});

describe("umbral_item_history", () => {
  test("24h returns hourly resolution with points, market scope and money text", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const res = await itemHistoryTool.handler(deps, { item: 12360, ...FULL_MARKET, period: "24h" });
    expect(res.resolution).toBe("hourly");
    expect(res.resolution_unit).toBe("1h");
    expect(res.order).toBe("newest_first");
    expect(res.house_id).toBe(11);
    expect((res.market as Record<string, unknown>).realm).toBe("normal");
    const rows = rowsOf(res);
    expect(rows).toHaveLength(2);
    // Newest point first: BASE+3600 precedes BASE.
    expect(rows[0]?.market_value).toBe(430000);
    expect(rows[0]?.market_value_text).toBe("43g 0s 0c");
    expect(rows[0]).toHaveProperty("time", "2023-11-14T23:13:20.000Z");
    expect(rows[1]?.market_value).toBe(420000);
    expect(rows[0]).not.toHaveProperty("published_at");
    expect(res).toHaveProperty("published_at");
  });

  test("resolves exact names against the house snapshot and rejects partial names", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const res = await itemHistoryTool.handler(deps, { item: "arcanite bar", ...FULL_MARKET });
    expect((res.item as Record<string, unknown>).id).toBe(12360);
    const ambiguous = await errorOf(
      itemHistoryTool.handler(deps, { item: "arcanite", ...FULL_MARKET }),
    );
    expect(ambiguous.code).toBe("ambiguous_item");
  });

  test("invalid period is a validation error listing the values", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const err = await errorOf(
      itemHistoryTool.handler(deps, { item: 12360, ...FULL_MARKET, period: "1y" }),
    );
    expect(err.code).toBe("validation");
    expect(err.message).toContain("24h");
  });
});

describe("umbral_tooltip", () => {
  test("returns tooltip lines with the selected house price", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const res = await tooltipTool.handler(deps, { item: 12360, ...FULL_MARKET });
    const lines = res.lines as Array<Record<string, unknown>>;
    expect(lines).toHaveLength(4);
    // Separator lines carry no text upstream: null, never a failure.
    expect(lines[1]).toEqual({
      text: null,
      color: null,
      right_text: null,
      kind: "hr",
      amount: null,
      amount_text: null,
    });
    expect(lines[0]).toMatchObject({
      text: "Arcanite Bar",
      color: "#ffd100",
      kind: null,
      amount: null,
      amount_text: null,
    });
    expect(lines[2]).toMatchObject({ kind: "desc", text: "A solid bar of arcanite." });
    // Money lines surface upstream `m` as an integer-copper pair.
    expect(lines[3]).toMatchObject({
      kind: "money",
      text: "Sell Price:",
      amount: 5000,
      amount_text: "50s 0c",
    });
    const price = res.price as Record<string, unknown>;
    expect(price.house_id).toBe(11);
    expect(price.min_price).toBe(400000);
    expect(price.min_price_text).toBe("40g 0s 0c");
    expect(price.market_value_text).toBe("42g 0s 0c");
  });

  test("resolves exact names and reports a missing house price as null", async () => {
    const client = new FakeUpstream();
    client.tooltipPriceMin = null;
    const deps = makeDeps(client);
    const res = await tooltipTool.handler(deps, { item: "Arcanite Bar", ...FULL_MARKET });
    expect(res.price).toBeNull();
    expect((res.item as Record<string, unknown>).name).toBe("Arcanite Bar");
  });
});

function controlledRows(): unknown[][] {
  return [
    itemRow({
      id: 1,
      name: "Thorium Bar",
      q: 3,
      cls: 7,
      ilvl: 50,
      minp: 5000,
      mkt: 123456,
      med: 5100,
      qty: 10,
      n: 2,
    }),
    itemRow({
      id: 2,
      name: "Thorium Ore",
      q: 1,
      cls: 7,
      ilvl: 35,
      minp: 3000,
      mkt: 3100,
      med: 3050,
      qty: 50,
      n: 9,
    }),
    itemRow({
      id: 3,
      name: "Arcanite Bar",
      q: 3,
      cls: 7,
      ilvl: 60,
      minp: 9000,
      mkt: 9100,
      med: 9050,
      qty: 2,
      n: 1,
    }),
    itemRow({
      id: 4,
      name: "Cloth",
      q: 1,
      cls: 4,
      ilvl: 10,
      minp: null,
      mkt: null,
      med: null,
      qty: 5,
      n: 1,
    }),
  ];
}

describe("umbral_house_items", () => {
  test("filters by name, quality, class, levels, price and quantity; money text is exact", async () => {
    const client = new FakeUpstream();
    client.itemRows = controlledRows();
    const deps = makeDeps(client);
    const ids = async (args: Record<string, unknown>): Promise<number[]> => {
      const res = await houseItemsTool.handler(deps, { ...FULL_MARKET, ...args });
      return rowsOf(res).map((r) => r.id as number);
    };
    expect(await ids({ query: "thorium" })).toEqual([1, 2]);
    expect(await ids({ quality: 3 })).toEqual([1, 3]);
    expect(await ids({ item_class: 4 })).toEqual([4]);
    expect(await ids({ min_item_level: 40, max_item_level: 60 })).toEqual([1, 3]);
    expect(await ids({ min_price: 4000 })).toEqual([1, 3]);
    expect(await ids({ max_price: 5000 })).toEqual([1, 2]);
    expect(await ids({ min_quantity: 10 })).toEqual([1, 2]);

    const res = await houseItemsTool.handler(deps, { ...FULL_MARKET, query: "thorium bar" });
    const row = rowsOf(res)[0] as Record<string, unknown>;
    expect(row.market_value).toBe(123456);
    expect(row.market_value_text).toBe("12g 34s 56c");
    expect(row.url).toBe("https://umbralmarket.com/forever/item/1");
  });

  test("sorts deterministically with null prices last, and pages with totals", async () => {
    const client = new FakeUpstream();
    client.itemRows = controlledRows();
    const deps = makeDeps(client);
    const desc = await houseItemsTool.handler(deps, { ...FULL_MARKET, sort: "-min_price" });
    expect(rowsOf(desc).map((r) => r.id)).toEqual([3, 1, 2, 4]);
    const byName = await houseItemsTool.handler(deps, { ...FULL_MARKET, sort: "name" });
    expect(rowsOf(byName).map((r) => r.id)).toEqual([3, 4, 1, 2]);

    const first = await houseItemsTool.handler(deps, { ...FULL_MARKET, limit: 2 });
    expect(pageOf(first)).toMatchObject({
      limit: 2,
      offset: 0,
      total: 4,
      returned: 2,
      has_more: true,
      next_offset: 2,
      truncated: false,
    });
    const second = await houseItemsTool.handler(deps, { ...FULL_MARKET, limit: 2, offset: 2 });
    expect(pageOf(second)).toMatchObject({ returned: 2, has_more: false, next_offset: null });
  });

  test("validates limits, sort keys and inverted ranges with structured messages", async () => {
    const client = new FakeUpstream();
    client.itemRows = controlledRows();
    const deps = makeDeps(client);
    const bigLimit = await errorOf(houseItemsTool.handler(deps, { ...FULL_MARKET, limit: 10000 }));
    expect(bigLimit.code).toBe("validation");
    expect(bigLimit.message).toContain("200");
    const badSort = await errorOf(houseItemsTool.handler(deps, { ...FULL_MARKET, sort: "bogus" }));
    expect(badSort.code).toBe("validation");
    expect(badSort.message).toContain("min_price");
    const inverted = await errorOf(
      houseItemsTool.handler(deps, { ...FULL_MARKET, min_price: 10, max_price: 1 }),
    );
    expect(inverted.code).toBe("validation");
    expect(inverted.message).toContain("min_price");
  });

  test("property: walking filtered pages covers every match exactly once, variants included", async () => {
    const rnd = mulberry32(99);
    interface Spec {
      id: number;
      name: string;
      quality: number;
      quantity: number;
      bkey: string;
      sfx: string;
    }
    const sfxCycle = ["", "of the Bear", "of the Tiger"];
    const specs: Spec[] = [];
    const rows: unknown[][] = [];
    for (let i = 0; i < 130; i += 1) {
      const variant = Math.floor(i / 13);
      const spec: Spec = {
        id: 2000 + (i % 13),
        name: `Relic ${i % 29}`,
        quality: i % 8,
        quantity: i % 7,
        bkey: `b${variant}`,
        sfx: sfxCycle[variant % 3] as string,
      };
      specs.push(spec);
      rows.push(
        itemRow({
          id: spec.id,
          name: spec.name,
          q: spec.quality,
          qty: spec.quantity,
          minp: i % 17 === 0 ? null : 1000 + Math.floor(rnd() * 50000),
          mkt: 2000,
          med: 1900,
          bkey: spec.bkey,
          sfx: spec.sfx,
          n: 1,
        }),
      );
    }
    const client = new FakeUpstream();
    client.itemRows = rows;
    const deps = makeDeps(client);

    const expected = specs
      .filter((s) => s.quality === 2)
      .sort(
        (a, b) =>
          b.quantity - a.quantity ||
          a.id - b.id ||
          (a.bkey < b.bkey ? -1 : a.bkey > b.bkey ? 1 : 0) ||
          (a.sfx < b.sfx ? -1 : a.sfx > b.sfx ? 1 : 0),
      )
      .map((s) => `${s.id}|${s.bkey}|${s.sfx}`);

    const collected: string[] = [];
    let offset = 0;
    for (let guard = 0; guard < 100; guard += 1) {
      const res = await houseItemsTool.handler(deps, {
        ...FULL_MARKET,
        quality: 2,
        sort: "-quantity",
        limit: 7,
        offset,
      });
      const page = pageOf(res);
      expect(page.total).toBe(expected.length);
      for (const row of rowsOf(res)) {
        collected.push(`${row.id as number}|${row.bkey as string}|${row.sfx as string}`);
      }
      if (page.has_more !== true) break;
      offset = page.next_offset as number;
    }
    expect(collected).toEqual(expected);
    expect(new Set(collected).size).toBe(collected.length);
  });
});

describe("umbral_house_history", () => {
  test("returns daily values with null days, item-id filter and day range", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const res = await houseHistoryTool.handler(deps, { ...FULL_MARKET });
    const rows = rowsOf(res);
    expect(rows.map((r) => r.id)).toEqual([12360, 12809]);
    const values = rows[0]?.values as Array<Record<string, unknown> | null>;
    expect(values[0]?.market_value).toBe(420001);
    expect(values[0]?.market_value_text).toBe("42g 0s 1c");
    expect(values[0]?.date).toBe("2023-11-14");
    expect(values[0]).not.toHaveProperty("published_at");
    expect(res).toHaveProperty("published_at");
    expect(res.notes).toEqual(["Averaged values are rounded to the nearest copper."]);
    expect(values[1]).toBeNull();

    const only = await houseHistoryTool.handler(deps, { ...FULL_MARKET, item_ids: [12809] });
    expect(rowsOf(only).map((r) => r.id)).toEqual([12809]);
    expect(pageOf(only).total).toBe(1);

    const ranged = await houseHistoryTool.handler(deps, { ...FULL_MARKET, from: "2023-11-15" });
    const rangedRows = rowsOf(ranged);
    const firstRanged = rangedRows[0];
    if (!firstRanged) throw new Error("expected a ranged row");
    expect((firstRanged.values as unknown[]).length).toBe(1);
    expect((res.days as Array<Record<string, unknown>>).length).toBe(2);
    expect((ranged.days as Array<Record<string, unknown>>)[0]?.date).toBe("2023-11-15");
  });

  test("rejects impossible and inverted date ranges", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const impossible = await errorOf(
      houseHistoryTool.handler(deps, { ...FULL_MARKET, from: "2023-02-30" }),
    );
    expect(impossible.code).toBe("validation");
    const inverted = await errorOf(
      houseHistoryTool.handler(deps, { ...FULL_MARKET, from: "2023-11-16", to: "2023-11-15" }),
    );
    expect(inverted.code).toBe("validation");
  });
});

describe("cancellation", () => {
  test("cancelling one waiter ends its wait without cancelling the shared work", async () => {
    let resolveShared: ((value: number) => void) | undefined;
    const shared = new Promise<number>((resolve) => {
      resolveShared = resolve;
    });
    const controller = new AbortController();
    const waiter = runWithCancellation(shared, controller.signal);
    controller.abort();
    let caught: unknown;
    try {
      await waiter;
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ToolCancelledError);

    const other = runWithCancellation(shared);
    resolveShared?.(42);
    expect(await other).toBe(42);
  });

  test("an already-aborted signal rejects before any work is awaited", async () => {
    const controller = new AbortController();
    controller.abort();
    let caught: unknown;
    try {
      await runWithCancellation(Promise.resolve(1), controller.signal);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ToolCancelledError);
  });
});

describe("in-memory MCP client", () => {
  test("lists exactly the eighteen tools with read-only annotations and calls through", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client, {
      UMBRAL_REGION: "eu",
      UMBRAL_REALM: "normal",
      UMBRAL_FACTION: "alliance",
    });
    const server = createServer(deps);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "umbral-test", version: "0.0.1" });
    await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);
    try {
      const listed = await mcpClient.listTools();
      expect(listed.tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
      for (const tool of listed.tools) {
        expect(tool.annotations).toMatchObject({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        });
        expect(tool.description).toBeTruthy();
      }
      const call = await mcpClient.callTool({ name: "umbral_houses", arguments: { region: "eu" } });
      const content = call.content as Array<{ type: string; text?: string }>;
      const first = content[0];
      if (first?.type !== "text" || typeof first.text !== "string")
        throw new Error("expected text content");
      const parsed = JSON.parse(first.text) as Record<string, unknown>;
      expect(parsed.region).toBe("eu");
      expect(parsed.sets).toHaveLength(5);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  test("structured market_not_set error reaches the client when unconfigured", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const server = createServer(deps);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const mcpClient = new Client({ name: "umbral-test", version: "0.0.1" });
    await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);
    try {
      const call = await mcpClient.callTool({ name: "umbral_houses", arguments: {} });
      expect(call.isError).toBe(true);
      const content = call.content as Array<{ type: string; text?: string }>;
      const first = content[0];
      if (first?.type !== "text" || typeof first.text !== "string")
        throw new Error("expected text content");
      const parsed = JSON.parse(first.text) as { error: { code: string } };
      expect(parsed.error.code).toBe("market_not_set");
      expect(client.calls).toEqual([]);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});
