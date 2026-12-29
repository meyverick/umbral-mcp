import { describe, expect, test } from "bun:test";

import { craftCostTool } from "../src/tools/craft-cost.ts";
import { shoppingListTool } from "../src/tools/shopping-list.ts";
import { materialsOf, recipeRow } from "./crafting-fixture.ts";
import { FakeUpstream, FULL_MARKET, makeDeps } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

describe("planner probes (lead review)", () => {
  function probeClient(rows: unknown[][], recipes: Array<Record<string, unknown>>): FakeUpstream {
    const client = new FakeUpstream();
    client.itemRows = rows;
    client.recipesOverride = recipes;
    return client;
  }
  function leafCostSum(lines: Array<Record<string, unknown>>): number {
    let sum = 0;
    for (const line of lines) {
      if (line.source === "craft") {
        sum += leafCostSum((line.materials as Array<Record<string, unknown>>) ?? []);
      } else if (typeof line.cost === "number") {
        sum += line.cost;
      }
    }
    return sum;
  }
  function findLines(
    lines: Array<Record<string, unknown>>,
    id: number,
  ): Array<Record<string, unknown>> {
    const found: Array<Record<string, unknown>> = [];
    for (const line of lines) {
      if (line.id === id) found.push(line);
      if (Array.isArray(line.materials))
        found.push(...findLines(line.materials as Array<Record<string, unknown>>, id));
    }
    return found;
  }

  test("probe 1: no phantom materials when a part switches from craft to buy at its final demand", async () => {
    const deps = makeDeps(
      probeClient(
        [
          itemRow({ id: 9101, name: "M", mkt: 9, minp: 9, med: 9, qty: 100 }),
          itemRow({ id: 9102, name: "N", mkt: 1000, minp: 1000, med: 1000, qty: 100 }),
          itemRow({ id: 9103, name: "C", mkt: 100, minp: 100, med: 100, qty: 100 }),
          itemRow({ id: 9104, name: "G", mkt: 10, minp: 10, med: 10, qty: 100 }),
          itemRow({ id: 9105, name: "P", mkt: 9999, minp: 9999, med: 9999, qty: 100 }),
        ],
        [
          recipeRow({
            spell: 401,
            name: "P",
            product: 9105,
            reagents: [
              [9101, 5],
              [9102, 1],
            ],
          }),
          recipeRow({ spell: 402, name: "N", product: 9102, reagents: [[9101, 1]] }),
          recipeRow({ spell: 403, name: "M", product: 9101, qty: 5, reagents: [[9103, 1]] }),
          recipeRow({ spell: 404, name: "C", product: 9103, reagents: [[9104, 4]] }),
        ],
      ),
    );
    const shop = await shoppingListTool.handler(deps, {
      items: [{ item: 9105, quantity: 1 }],
      ...FULL_MARKET,
    });
    expect(materialsOf(shop)).toEqual([
      expect.objectContaining({ id: 9101, quantity: 6, source: "buy", cost: 54 }),
    ]);
    expect(shop.total_cost).toBe(54);
    const crafts = shop.intermediate_crafts as Array<Record<string, unknown>>;
    expect(crafts.map((c) => c.id)).toEqual([9102]);

    const cost = await craftCostTool.handler(deps, { item: 9105, ...FULL_MARKET });
    expect(cost.total_cost).toBe(shop.total_cost);
    expect(leafCostSum(materialsOf(cost))).toBe(54);
  });

  test("probe 2: a requested item that is also a part is crafted once for both", async () => {
    const deps = makeDeps(
      probeClient(
        [
          itemRow({ id: 9203, name: "m", mkt: 10, minp: 10, med: 10, qty: 100 }),
          itemRow({ id: 9201, name: "A", mkt: 5000, minp: 5000, med: 5000, qty: 100 }),
          itemRow({ id: 9202, name: "B", mkt: 5000, minp: 5000, med: 5000, qty: 100 }),
        ],
        [
          recipeRow({ spell: 501, name: "A", product: 9201, qty: 5, reagents: [[9203, 4]] }),
          recipeRow({ spell: 502, name: "B", product: 9202, reagents: [[9201, 1]] }),
        ],
      ),
    );
    const shop = await shoppingListTool.handler(deps, {
      items: [
        { item: 9201, quantity: 1 },
        { item: 9202, quantity: 1 },
      ],
      ...FULL_MARKET,
    });
    expect(materialsOf(shop)).toEqual([
      expect.objectContaining({ id: 9203, quantity: 4, cost: 40 }),
    ]);
    expect(shop.total_cost).toBe(40);
    const products = shop.products as Array<Record<string, unknown>>;
    expect(products[0]).toMatchObject({
      id: 9201,
      crafts: 1,
      produced_quantity: 5,
      leftover_quantity: 3,
    });
  });

  test("probe 3: craft_cost and shopping_list totals agree on a shared intermediate", async () => {
    const deps = makeDeps(
      probeClient(
        [
          itemRow({ id: 9303, name: "m", mkt: 10, minp: 10, med: 10, qty: 100 }),
          itemRow({ id: 9301, name: "X", mkt: 9999, minp: 9999, med: 9999, qty: 100 }),
          itemRow({ id: 9302, name: "Y", mkt: 9999, minp: 9999, med: 9999, qty: 100 }),
          itemRow({ id: 9300, name: "P", mkt: 9999, minp: 9999, med: 9999, qty: 100 }),
        ],
        [
          recipeRow({
            spell: 601,
            name: "P",
            product: 9300,
            reagents: [
              [9301, 1],
              [9302, 1],
            ],
          }),
          recipeRow({ spell: 602, name: "Y", product: 9302, reagents: [[9301, 1]] }),
          recipeRow({ spell: 603, name: "X", product: 9301, qty: 5, reagents: [[9303, 4]] }),
        ],
      ),
    );
    const cost = await craftCostTool.handler(deps, { item: 9300, ...FULL_MARKET });
    const shop = await shoppingListTool.handler(deps, {
      items: [{ item: 9300, quantity: 1 }],
      ...FULL_MARKET,
    });
    expect(cost.total_cost).toBe(40);
    expect(shop.total_cost).toBe(cost.total_cost);
    expect(leafCostSum(materialsOf(cost))).toBe(40);
    const xLines = findLines(materialsOf(cost), 9301);
    expect(xLines).toHaveLength(2);
    expect(xLines.filter((l) => l.shared === true)).toHaveLength(1);
    expect(xLines.filter((l) => l.shared !== true)[0]?.cost).toBe(40);
    const crafts = shop.intermediate_crafts as Array<Record<string, unknown>>;
    expect(crafts.map((c) => [c.id, c.crafts, c.leftover_quantity])).toEqual([
      [9301, 1, 3],
      [9302, 1, 0],
    ]);
  });

  test("probe 4: an incomplete intermediate craft is still listed with its unknown leaf", async () => {
    const deps = makeDeps(
      probeClient(
        [itemRow({ id: 9400, name: "P", mkt: 9999, minp: 9999, med: 9999, qty: 100 })],
        [
          recipeRow({ spell: 701, name: "P", product: 9400, reagents: [[9401, 1]] }),
          recipeRow({ spell: 702, name: "X", product: 9401, reagents: [[9499, 2]] }),
        ],
      ),
    );
    const shop = await shoppingListTool.handler(deps, {
      items: [{ item: 9400, quantity: 1 }],
      ...FULL_MARKET,
    });
    expect(shop.complete).toBe(false);
    expect(shop.total_cost).toBeNull();
    const crafts = shop.intermediate_crafts as Array<Record<string, unknown>>;
    expect(crafts.map((c) => c.id)).toEqual([9401]);
    expect(materialsOf(shop)).toEqual([
      expect.objectContaining({ id: 9499, quantity: 2, source: "unknown" }),
    ]);
    const cost = await craftCostTool.handler(deps, { item: 9400, ...FULL_MARKET });
    expect(cost.complete).toBe(false);
    const xNode = materialsOf(cost)[0] as Record<string, unknown>;
    expect(xNode).toMatchObject({ id: 9401, source: "craft" });
    expect((xNode.materials as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: 9499,
      source: "unknown",
    });
  });
});

describe("planner bugfix probes (lead review 2)", () => {
  test("bug 1: a craft's own spare output never feeds its input chain", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({ id: 1, name: "A", mkt: 1000, minp: 1000, med: 1000, qty: 10, sold_per_day: 2 }),
      // B (2) deliberately unlisted.
    ];
    client.recipesOverride = [
      recipeRow({ spell: 801, name: "A", product: 1, qty: 5, reagents: [[2, 1]] }),
      recipeRow({ spell: 802, name: "B", product: 2, reagents: [[1, 1]] }),
    ];
    const deps = makeDeps(client);
    const shop = await shoppingListTool.handler(deps, {
      items: [{ item: 1, quantity: 1 }],
      ...FULL_MARKET,
    });
    expect(shop.total_cost).toBe(1000);
    expect(shop.complete).toBe(true);
    expect(materialsOf(shop)).toEqual([
      expect.objectContaining({ id: 1, quantity: 1, source: "buy", cost: 1000 }),
    ]);
    const cost = await craftCostTool.handler(deps, { item: 1, ...FULL_MARKET });
    expect(cost.total_cost).toBe(1000);
    expect(cost.complete).toBe(true);
  });

  test("bug 2: back-edge purchase appears in the tree (tree lines sum to total)", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({ id: 1, name: "One", mkt: 22, minp: 22, med: 22, qty: 50, sold_per_day: 2 }),
      itemRow({ id: 2, name: "Two", mkt: 58, minp: 58, med: 58, qty: 50, sold_per_day: 2 }),
      itemRow({ id: 8, name: "Eight", mkt: 25, minp: 25, med: 25, qty: 50, sold_per_day: 2 }),
      // Item 5 deliberately unlisted (crafted only).
    ];
    client.recipesOverride = [
      recipeRow({
        spell: 901,
        name: "One",
        product: 1,
        qty: 4,
        reagents: [
          [2, 5],
          [5, 5],
          [8, 4],
        ],
      }),
      recipeRow({ spell: 902, name: "Five", product: 5, qty: 4, reagents: [[1, 1]] }),
    ];
    const deps = makeDeps(client);
    const shop = await shoppingListTool.handler(deps, {
      items: [{ item: 1, quantity: 3 }],
      ...FULL_MARKET,
    });
    expect(shop.total_cost).toBe(434);
    expect(materialsOf(shop)).toEqual([
      expect.objectContaining({ id: 1, quantity: 2, source: "buy", cost: 44 }),
      expect.objectContaining({ id: 2, quantity: 5, cost: 290 }),
      expect.objectContaining({ id: 8, quantity: 4, cost: 100 }),
    ]);
    const cost = await craftCostTool.handler(deps, { item: 1, quantity: 3, ...FULL_MARKET });
    expect(cost.total_cost).toBe(434);
    const leafSum = (lines: Array<Record<string, unknown>>): number =>
      lines.reduce((sum, line) => {
        if (line.source === "craft") {
          return sum + leafSum((line.materials as Array<Record<string, unknown>>) ?? []);
        }
        return sum + (typeof line.cost === "number" ? line.cost : 0);
      }, 0);
    expect(leafSum(materialsOf(cost))).toBe(434);
  });

  test("bug 3: craft buckets produce leftovers before buy-only buckets buy", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({ id: 1, name: "One", mkt: 9999, minp: 9999, med: 9999, qty: 10, sold_per_day: 2 }),
      itemRow({ id: 3, name: "Three", mkt: 9999, minp: 9999, med: 9999, qty: 10, sold_per_day: 2 }),
      itemRow({ id: 6, name: "Six", mkt: 8, minp: 8, med: 8, qty: 100, sold_per_day: 2 }),
      itemRow({ id: 7, name: "Seven", mkt: 36, minp: 36, med: 36, qty: 100, sold_per_day: 2 }),
      itemRow({ id: 8, name: "Eight", mkt: 32, minp: 32, med: 32, qty: 100, sold_per_day: 2 }),
    ];
    client.recipesOverride = [
      recipeRow({
        spell: 1001,
        name: "One",
        product: 1,
        qty: 5,
        reagents: [
          [7, 4],
          [6, 4],
        ],
      }),
      recipeRow({
        spell: 1002,
        name: "Three",
        profession: "cooking",
        product: 3,
        reagents: [
          [8, 1],
          [7, 1],
        ],
      }),
      recipeRow({
        spell: 1003,
        name: "Seven",
        profession: "cooking",
        product: 7,
        qty: 4,
        reagents: [[8, 1]],
      }),
    ];
    const deps = makeDeps(client);
    const shop = await shoppingListTool.handler(deps, {
      items: [
        { item: 1, quantity: 2 },
        { item: 3, quantity: 1 },
      ],
      ...FULL_MARKET,
    });
    const seven = materialsOf(shop).find((m) => m.id === 7);
    expect(seven).toMatchObject({ quantity: 1, source: "buy", cost: 36 });
    expect(shop.total_cost).toBe(132);
    const crafts = shop.intermediate_crafts as Array<Record<string, unknown>>;
    // The cooking craft's 3 spare units are consumed by the alchemy bucket, leaving 0.
    expect(crafts).toContainEqual(
      expect.objectContaining({ id: 7, crafts: 1, produced_quantity: 4, leftover_quantity: 0 }),
    );
  });
});

describe("tree from planner records (lead review 3)", () => {
  test("back-edge purchase appears in the tree even when the item also has a bucket craft", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({ id: 1, name: "One", mkt: 34, minp: 34, med: 34, qty: 100, sold_per_day: 2 }),
      itemRow({ id: 6, name: "Six", mkt: 34, minp: 34, med: 34, qty: 100, sold_per_day: 2 }),
      itemRow({
        id: 6217,
        name: "Copper Rod",
        mkt: 42,
        minp: 42,
        med: 42,
        qty: 100,
        sold_per_day: 2,
      }),
      // Item 2 deliberately unlisted (crafted only).
    ];
    client.recipesOverride = [
      recipeRow({ spell: 1101, name: "One", product: 1, qty: 5, reagents: [[6217, 5]] }),
      recipeRow({ spell: 1102, name: "Two", product: 2, qty: 5, reagents: [[6, 4]] }),
      recipeRow({ spell: 1103, name: "Copper Rod", product: 6217, qty: 5, reagents: [[6, 4]] }),
      recipeRow({ spell: 1104, name: "Six", product: 6, qty: 5, reagents: [[2, 1]] }),
    ];
    const deps = makeDeps(client);
    const cost = await craftCostTool.handler(deps, {
      item: 1,
      quantity: 7,
      intermediates: "any",
      ...FULL_MARKET,
    });
    expect(cost.total_cost).toBe(136);
    const leafSum = (lines: Array<Record<string, unknown>>): number =>
      lines.reduce((sum, line) => {
        if (line.source === "craft") {
          return sum + leafSum((line.materials as Array<Record<string, unknown>>) ?? []);
        }
        return sum + (typeof line.cost === "number" ? line.cost : 0);
      }, 0);
    expect(leafSum(materialsOf(cost))).toBe(136);
    const shop = await shoppingListTool.handler(deps, {
      items: [{ item: 1, quantity: 7 }],
      intermediates: "any",
      ...FULL_MARKET,
    });
    expect(shop.total_cost).toBe(136);
    expect(materialsOf(shop)).toEqual([
      expect.objectContaining({ id: 6, quantity: 4, source: "buy", cost: 136 }),
    ]);
  });
});
