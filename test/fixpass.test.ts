import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { formatCopper } from "../src/format.ts";
import { createServer } from "../src/server.ts";
import { houseHistoryTool } from "../src/tools/house-history.ts";
import { houseItemsTool } from "../src/tools/house-items.ts";
import { housesTool } from "../src/tools/houses.ts";
import { itemTool } from "../src/tools/item.ts";
import { itemHistoryTool } from "../src/tools/item-history.ts";
import { recipesTool } from "../src/tools/recipes.ts";
import { searchTool } from "../src/tools/search.ts";
import { tooltipTool } from "../src/tools/tooltip.ts";
import { BASE, FakeUpstream, FULL_MARKET, makeDeps, pageOf, rowsOf } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

interface MoneyPairFound {
  name: string;
  value: unknown;
  text: unknown;
}

/** Collects every `<name>`/`<name>_text` sibling pair found anywhere in a result. */
function collectMoneyPairs(node: unknown, out: MoneyPairFound[]): void {
  if (Array.isArray(node)) {
    for (const entry of node) collectMoneyPairs(entry, out);
    return;
  }
  if (node === null || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (key.endsWith("_text")) {
      const name = key.slice(0, -"_text".length);
      // right_text (tooltip lines) is not money.
      if (name !== "right" && name in record) {
        out.push({ name, value: record[name], text: value });
      }
    }
    collectMoneyPairs(value, out);
  }
}

describe("fix-pass regressions", () => {
  test("item history defaults to the common limit of 20 with a continuation", async () => {
    const client = new FakeUpstream();
    client.itemHistoryPoints = Array.from({ length: 24 }, (_, i) => [
      BASE + i * 3600,
      400000 + i,
      420000,
      410000,
      12,
    ]);
    const deps = makeDeps(client);
    const first = await itemHistoryTool.handler(deps, {
      item: 12360,
      ...FULL_MARKET,
      period: "24h",
    });
    expect(pageOf(first)).toMatchObject({
      limit: 20,
      returned: 20,
      total: 24,
      has_more: true,
      next_offset: 20,
    });
    const second = await itemHistoryTool.handler(deps, {
      item: 12360,
      ...FULL_MARKET,
      period: "24h",
      offset: 20,
    });
    expect(pageOf(second)).toMatchObject({ returned: 4, has_more: false, next_offset: null });
  });

  test("fractional averaged prices round value and text to the nearest copper, and say so", async () => {
    const client = new FakeUpstream();
    client.itemHistoryPoints = [[BASE, 400000, 420000.5, 410000.49, 12]];
    const deps = makeDeps(client);
    const history = await itemHistoryTool.handler(deps, {
      item: 12360,
      ...FULL_MARKET,
      period: "24h",
    });
    const point = rowsOf(history)[0] as Record<string, unknown>;
    expect(point.market_value).toBe(420001);
    expect(point.market_value_text).toBe("42g 0s 1c");
    expect(point.median).toBe(410000);
    expect(point.median_text).toBe("41g 0s 0c");
    expect(history.notes).toEqual(["Averaged values are rounded to the nearest copper."]);

    client.itemTsm = {
      sold_per_day: 2.5,
      sale_rate: 0.4,
      avg_sale: 415000.5,
      market: 420000,
      historical: 400000,
      ts: BASE,
    };
    const item = await itemTool.handler(deps, { item: 12360, region: "eu" });
    const tsm = item.tsm as Record<string, unknown>;
    expect(tsm.avg_sale).toBe(415001);
    expect(tsm.avg_sale_text).toBe("41g 50s 1c");
    expect(item.notes).toEqual(["Averaged values are rounded to the nearest copper."]);
  });

  test("every money pair across all eight tools is integer copper matching its text, or both null", async () => {
    const pairsByTool = new Map<string, MoneyPairFound[]>();
    const collectFor = (tool: string, result: Record<string, unknown>): void => {
      const pairs: MoneyPairFound[] = [];
      collectMoneyPairs(result, pairs);
      pairsByTool.set(tool, pairs);
    };

    {
      const client = new FakeUpstream();
      collectFor("umbral_houses", await housesTool.handler(makeDeps(client), { region: "eu" }));
    }
    {
      const client = new FakeUpstream();
      collectFor("umbral_search", await searchTool.handler(makeDeps(client), { query: "thorium" }));
    }
    {
      const client = new FakeUpstream();
      client.itemTsm = {
        sold_per_day: 2.5,
        sale_rate: 0.4,
        avg_sale: 415000.5,
        market: 420000.49,
        historical: 400000.5,
        ts: BASE,
      };
      const res = await itemTool.handler(makeDeps(client), { item: 12360, region: "eu" });
      collectFor("umbral_item", res);
      const tsm = res.tsm as Record<string, unknown>;
      expect(tsm.avg_sale).toBe(415001);
      expect(tsm.market).toBe(420000);
      expect(tsm.historical).toBe(400001);
    }
    {
      const client = new FakeUpstream();
      client.itemHistoryPoints = [
        [BASE, 400000.49, 420000.5, 410000.49, 12],
        [BASE + 3600, 410000.5, 430000.49, 420000.5, 10],
        [BASE + 7200, null, null, null, null],
      ];
      const res = await itemHistoryTool.handler(makeDeps(client), {
        item: 12360,
        ...FULL_MARKET,
        period: "24h",
      });
      collectFor("umbral_item_history", res);
      const rows = rowsOf(res);
      // Newest first: the null BASE+7200 point leads, then +3600, then BASE.
      expect(res.order).toBe("newest_first");
      expect(rows[0]?.min_price).toBeNull();
      expect(rows[1]?.min_price).toBe(410001);
      expect(rows[1]?.market_value).toBe(430000);
      expect(rows[1]?.median).toBe(420001);
      expect(rows[2]?.min_price).toBe(400000);
      expect(rows[2]?.market_value).toBe(420001);
      expect(rows[2]?.median).toBe(410000);
    }
    {
      const client = new FakeUpstream();
      collectFor(
        "umbral_tooltip",
        await tooltipTool.handler(makeDeps(client), { item: 12360, ...FULL_MARKET }),
      );
    }
    {
      const client = new FakeUpstream();
      client.itemRows = [
        itemRow({ id: 1, minp: 400000, mkt: 420000, med: null }),
        itemRow({ id: 2, minp: null, mkt: null, med: null }),
      ];
      collectFor(
        "umbral_house_items",
        await houseItemsTool.handler(makeDeps(client), { ...FULL_MARKET }),
      );
    }
    {
      // The house-history fixture already carries fractional averages
      // (420000.5 and 1250.25), so this tool is exercised fractionally.
      const client = new FakeUpstream();
      collectFor(
        "umbral_house_history",
        await houseHistoryTool.handler(makeDeps(client), { ...FULL_MARKET }),
      );
    }
    {
      const client = new FakeUpstream();
      collectFor("umbral_recipes", await recipesTool.handler(makeDeps(client), { reagent: 12360 }));
    }

    expect([...pairsByTool.keys()].sort()).toEqual(
      [
        "umbral_house_history",
        "umbral_house_items",
        "umbral_houses",
        "umbral_item",
        "umbral_item_history",
        "umbral_recipes",
        "umbral_search",
        "umbral_tooltip",
      ].sort(),
    );
    for (const pairs of pairsByTool.values()) {
      for (const pair of pairs) {
        if (pair.value === null) {
          expect(pair.text).toBeNull();
        } else {
          expect(Number.isSafeInteger(pair.value)).toBe(true);
          expect(pair.text).toBe(formatCopper(pair.value as number));
        }
      }
    }
    for (const tool of [
      "umbral_item",
      "umbral_item_history",
      "umbral_tooltip",
      "umbral_house_items",
      "umbral_house_history",
    ]) {
      expect(pairsByTool.get(tool)?.length).toBeGreaterThan(0);
    }
    for (const tool of ["umbral_houses", "umbral_search", "umbral_recipes"]) {
      expect(pairsByTool.get(tool)).toEqual([]);
    }
  });

  test("umbral_item pages 220 price variants within the cap, in stable order", async () => {
    const client = new FakeUpstream();
    client.itemPricesOverride = Array.from({ length: 220 }, (_, i) => ({
      set: "B",
      label: "PvE",
      faction: i % 3 === 0 ? "alliance" : i % 3 === 1 ? "horde" : "neutral",
      house: 11 + (i % 3),
      bkey: `b${i}`,
      sfx: `Suffix ${i}`,
      ts: BASE,
      minp: 1000 + i,
      mkt: 2000 + i,
      med: 1900 + i,
      qty: 1,
      n: 1,
    }));
    const deps = makeDeps(client);

    const first = await itemTool.handler(deps, { item: 12360, region: "eu" });
    expect(pageOf(first)).toMatchObject({
      limit: 20,
      total: 220,
      returned: 20,
      has_more: true,
      next_offset: 20,
    });
    expect(JSON.stringify(first).length).toBeLessThanOrEqual(60_000);

    const collected: string[] = [];
    let offset = 0;
    for (let guard = 0; guard < 50; guard += 1) {
      const res = await itemTool.handler(deps, { item: 12360, region: "eu", limit: 200, offset });
      expect(JSON.stringify(res).length).toBeLessThanOrEqual(60_000);
      const page = pageOf(res);
      for (const row of res.prices as Array<Record<string, unknown>>) {
        collected.push(`${row.house_id as number}|${row.bkey as string}`);
      }
      if (page.has_more !== true) break;
      offset = page.next_offset as number;
    }
    const expected = (client.itemPricesOverride as Array<{ house: number; bkey: string }>).map(
      (p) => `${p.house}|${p.bkey}`,
    );
    expect(collected).toEqual(expected);
    expect(new Set(collected).size).toBe(220);
  });

  test("umbral_search pages the capped 50 locally with total and source flag", async () => {
    const client = new FakeUpstream();
    client.searchItems = Array.from({ length: 60 }, (_, i) => ({
      id: 5000 + i,
      name: `Widget ${i}`,
      q: 1,
    }));
    const deps = makeDeps(client);
    const first = await searchTool.handler(deps, { query: "widget" });
    expect(first.items).toHaveLength(20);
    expect(pageOf(first)).toMatchObject({
      total: 50,
      returned: 20,
      has_more: true,
      next_offset: 20,
    });
    expect(first.source_may_have_more).toBe(true);
    expect(client.exact("/api/forever/v1/search?q=widget&limit=50")).toBe(1);

    const last = await searchTool.handler(deps, { query: "widget", offset: 40 });
    expect(last.items).toHaveLength(10);
    expect(pageOf(last)).toMatchObject({
      total: 50,
      returned: 10,
      has_more: false,
      next_offset: null,
    });
    expect(last.source_may_have_more).toBe(true);

    const small = makeDeps(new FakeUpstream());
    const smallRes = await searchTool.handler(small, { query: "thorium" });
    expect(smallRes.source_may_have_more).toBe(false);
    expect(pageOf(smallRes).total).toBe(2);
  });
});

describe("validation through a real SDK client", () => {
  function textOf(call: unknown): string {
    const content = (call as { content: unknown }).content as Array<{
      type: string;
      text?: string;
    }>;
    const first = content[0];
    if (first?.type !== "text" || typeof first.text !== "string") {
      throw new Error("expected text content");
    }
    return first.text;
  }

  test("wrong types and missing required args are structured errors with no upstream calls", async () => {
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
      const search = listed.tools.find((t) => t.name === "umbral_search");
      expect(search?.inputSchema.required).toContain("query");
      const item = listed.tools.find((t) => t.name === "umbral_item");
      expect(item?.inputSchema.required).toContain("item");

      const wrongType = await mcpClient.callTool({
        name: "umbral_houses",
        arguments: { region: 7 },
      });
      expect(wrongType.isError).toBe(true);
      const e1 = JSON.parse(textOf(wrongType)) as { error: { code: string; message: string } };
      expect(e1.error.code).toBe("validation");
      expect(e1.error.message).toContain("region");

      const missingQuery = await mcpClient.callTool({ name: "umbral_search", arguments: {} });
      const e2 = JSON.parse(textOf(missingQuery)) as { error: { code: string; message: string } };
      expect(e2.error.code).toBe("validation");
      expect(e2.error.message).toContain("query");

      const missingItem = await mcpClient.callTool({
        name: "umbral_item",
        arguments: { region: "eu" },
      });
      const e3 = JSON.parse(textOf(missingItem)) as { error: { code: string; message: string } };
      expect(e3.error.code).toBe("validation");
      expect(e3.error.message).toContain("item");

      expect(client.calls).toEqual([]);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});
