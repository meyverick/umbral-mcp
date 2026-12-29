import { describe, expect, test } from "bun:test";

import { compareHousesTool } from "../src/tools/compare-houses.ts";
import { craftCostTool } from "../src/tools/craft-cost.ts";
import { craftingProfitTool } from "../src/tools/crafting-profit.ts";
import { recipesTool } from "../src/tools/recipes.ts";
import { shoppingListTool } from "../src/tools/shopping-list.ts";
import { historyPayload, materialsOf, recipeRow } from "./crafting-fixture.ts";
import { FakeUpstream, FULL_MARKET, makeDeps, rowsOf } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

function makeCooldownClient(): FakeUpstream {
  const client = new FakeUpstream();
  client.itemRows = [
    itemRow({
      id: 7004,
      name: "Raw Stuff",
      minp: 90,
      mkt: 100,
      med: 95,
      qty: 100,
      sold_per_day: 2,
    }),
    itemRow({
      id: 3577,
      name: "Gold Bar",
      minp: 900,
      mkt: 1000,
      med: 950,
      qty: 10,
      sold_per_day: 2,
    }),
    itemRow({
      id: 6037,
      name: "Truesilver Bar",
      minp: 1900,
      mkt: 2000,
      med: 1950,
      qty: 10,
      sold_per_day: 2,
    }),
    itemRow({
      id: 14342,
      name: "Mooncloth",
      minp: 7500,
      mkt: 8000,
      med: 7800,
      qty: 3,
      sold_per_day: 2,
    }),
    itemRow({
      id: 8001,
      name: "Top Widget",
      minp: 4900,
      mkt: 5000,
      med: 4950,
      qty: 10,
      sold_per_day: 2,
    }),
    itemRow({
      id: 8004,
      name: "Shared Leaf",
      minp: 90,
      mkt: 100,
      med: 95,
      qty: 10,
      sold_per_day: 2,
    }),
    itemRow({
      id: 8005,
      name: "Uses Gold",
      minp: 4900,
      mkt: 5000,
      med: 4950,
      qty: 10,
      sold_per_day: 2,
    }),
    itemRow({
      id: 8006,
      name: "Uses Truesilver",
      minp: 4900,
      mkt: 5000,
      med: 4950,
      qty: 10,
      sold_per_day: 2,
    }),
    itemRow({
      id: 8007,
      name: "Uses Mooncloth",
      minp: 4900,
      mkt: 5000,
      med: 4950,
      qty: 10,
      sold_per_day: 2,
    }),
  ];
  client.recipesOverride = [
    recipeRow({
      spell: 12159,
      name: "Smelt Gold",
      profession: "mining",
      product: 3577,
      reagents: [[7004, 1]],
    }),
    recipeRow({
      spell: 11479,
      name: "Transmute: Iron to Gold",
      profession: "alchemy",
      product: 3577,
      reagents: [[7004, 2]],
    }),
    recipeRow({
      spell: 12171,
      name: "Smelt Truesilver",
      profession: "mining",
      product: 6037,
      reagents: [[7004, 1]],
    }),
    recipeRow({
      spell: 11480,
      name: "Transmute: Mithril to Truesilver",
      profession: "alchemy",
      product: 6037,
      reagents: [[7004, 3]],
    }),
    recipeRow({
      spell: 18560,
      name: "Mooncloth",
      profession: "tailoring",
      product: 14342,
      reagents: [[7004, 1]],
    }),
    recipeRow({
      spell: 401,
      name: "Top Widget",
      profession: "alchemy",
      product: 8001,
      reagents: [
        [8002, 1],
        [8003, 1],
      ],
    }),
    recipeRow({
      spell: 402,
      name: "Branch A",
      profession: "alchemy",
      product: 8002,
      reagents: [[8004, 6]],
    }),
    recipeRow({
      spell: 403,
      name: "Branch B",
      profession: "alchemy",
      product: 8003,
      reagents: [[8004, 6]],
    }),
    recipeRow({
      spell: 404,
      name: "Uses Gold",
      profession: "alchemy",
      product: 8005,
      reagents: [[3577, 1]],
    }),
    recipeRow({
      spell: 405,
      name: "Uses Truesilver",
      profession: "alchemy",
      product: 8006,
      reagents: [[6037, 1]],
    }),
    recipeRow({
      spell: 406,
      name: "Uses Mooncloth",
      profession: "tailoring",
      product: 8007,
      reagents: [[14342, 1]],
    }),
  ];
  client.houseHistoryOverride = historyPayload({ 3577: 14, 6037: 14, 14342: 14, 8005: 14 });
  return client;
}

describe("W1/W5 cooldown marks follow the recipe", () => {
  test("craft_cost choosing the smelt for Gold Bar is unmarked at top level and in the item block", async () => {
    const deps = makeDeps(makeCooldownClient());
    const res = await craftCostTool.handler(deps, { item: 3577, ...FULL_MARKET });
    expect((res.recipe as Record<string, unknown>).spell).toBe(12159);
    expect(res).not.toHaveProperty("cooldown_minutes");
    expect(res).not.toHaveProperty("cooldown_hours");
    expect(res.item).not.toHaveProperty("cooldown_minutes");
    expect(res.item).not.toHaveProperty("cooldown_hours");
  });

  test("craft_cost for Truesilver choosing the smelt is unmarked", async () => {
    const deps = makeDeps(makeCooldownClient());
    const res = await craftCostTool.handler(deps, { item: 6037, ...FULL_MARKET });
    expect((res.recipe as Record<string, unknown>).spell).toBe(12171);
    expect(res).not.toHaveProperty("cooldown_minutes");
    expect(res.item).not.toHaveProperty("cooldown_minutes");
  });

  test("bought Gold Bar and Truesilver lines carry no item-level mark, but Mooncloth does (with hours)", async () => {
    const deps = makeDeps(makeCooldownClient());
    const gold = await craftCostTool.handler(deps, { item: 8005, ...FULL_MARKET });
    expect(materialsOf(gold)[0]).toMatchObject({ id: 3577, source: "buy" });
    expect(materialsOf(gold)[0]).not.toHaveProperty("cooldown_minutes");
    expect(materialsOf(gold)[0]).not.toHaveProperty("cooldown_hours");

    const trueSilver = await craftCostTool.handler(deps, { item: 8006, ...FULL_MARKET });
    expect(materialsOf(trueSilver)[0]).toMatchObject({ id: 6037, source: "buy" });
    expect(materialsOf(trueSilver)[0]).not.toHaveProperty("cooldown_minutes");

    const moon = await craftCostTool.handler(deps, { item: 8007, ...FULL_MARKET });
    expect(materialsOf(moon)[0]).toMatchObject({
      id: 14342,
      source: "buy",
      cooldown_minutes: 5700,
      cooldown_hours: 95,
    });
  });

  test("Mooncloth top craft (every recipe is a cooldown) is marked with hours", async () => {
    const deps = makeDeps(makeCooldownClient());
    const res = await craftCostTool.handler(deps, { item: 14342, ...FULL_MARKET });
    expect(res.cooldown_minutes).toBe(5700);
    expect(res.cooldown_hours).toBe(95);
    expect(res.item).toMatchObject({ cooldown_minutes: 5700, cooldown_hours: 95 });
  });

  test("crafting_profit cooldown none keeps the smelt unmarked, only excludes it and keeps the transmute marked", async () => {
    const deps = makeDeps(makeCooldownClient());
    const none = await craftingProfitTool.handler(deps, {
      ...FULL_MARKET,
      cooldown: "none",
      limit: 200,
    });
    const noneGold = rowsOf(none).filter((r) => (r.product as Record<string, unknown>).id === 3577);
    expect(noneGold).toHaveLength(1);
    expect(noneGold[0]?.spell).toBe(12159);
    expect(noneGold[0]).not.toHaveProperty("cooldown_minutes");
    expect(noneGold[0]).not.toHaveProperty("cooldown_hours");

    const only = await craftingProfitTool.handler(deps, {
      ...FULL_MARKET,
      cooldown: "only",
      limit: 200,
    });
    const onlyGold = rowsOf(only).filter((r) => (r.product as Record<string, unknown>).id === 3577);
    expect(onlyGold).toHaveLength(1);
    expect(onlyGold[0]?.spell).toBe(11479);
    expect(onlyGold[0]).toMatchObject({ cooldown_minutes: 60, cooldown_hours: 1 });

    const onlyTrue = rowsOf(only).filter((r) => (r.product as Record<string, unknown>).id === 6037);
    expect(onlyTrue.map((r) => r.spell)).toEqual([11480]);
  });
});

describe("W4 umbral_recipes cooldown rows", () => {
  test("cooldown recipe rows carry minutes, hours and group; smelt rows carry none", async () => {
    const deps = makeDeps(makeCooldownClient());
    const gold = await recipesTool.handler(deps, { product: 3577, limit: 200 });
    const bySpell = new Map(rowsOf(gold).map((r) => [r.spell, r]));
    expect(bySpell.get(11479)).toMatchObject({
      cooldown_minutes: 60,
      cooldown_hours: 1,
      cooldown_group: null,
    });
    expect(bySpell.get(12159)).not.toHaveProperty("cooldown_minutes");
    expect(bySpell.get(12159)).not.toHaveProperty("cooldown_hours");

    const moon = await recipesTool.handler(deps, { product: 14342 });
    expect(rowsOf(moon)[0]).toMatchObject({
      cooldown_minutes: 5700,
      cooldown_hours: 95,
      cooldown_group: null,
    });
  });
});

describe("W2 quantity_exceeds_listed compares the total bought quantity", () => {
  test("two branches of 6 with 10 listed warn on both buy lines", async () => {
    const deps = makeDeps(makeCooldownClient());
    const res = await craftCostTool.handler(deps, { item: 8001, ...FULL_MARKET });
    const branches = materialsOf(res);
    expect(branches).toHaveLength(2);
    for (const branch of branches) {
      const nested = branch.materials as Array<Record<string, unknown>>;
      expect(nested[0]).toMatchObject({ id: 8004, quantity: 6, listed_quantity: 10 });
      expect(nested[0]?.warnings).toEqual(["quantity_exceeds_listed"]);
    }
  });
});

describe("W3 auction cut per selling house", () => {
  test("compare_houses rows and houses carry the selling/chosen house cut percent", async () => {
    const client = new FakeUpstream();
    const row = (id: number, name: string, mkt: number) =>
      itemRow({ id, name, mkt, minp: mkt / 10, med: mkt, qty: 10, sold_per_day: 2 });
    client.itemRowsBySetFaction = {
      "B:horde": [row(501, "Gap", 1000)],
      "B:neutral": [row(501, "Gap", 2000)],
    };
    const filled = (mkt: number) =>
      Array.from({ length: 15 }, () => [mkt, mkt, mkt, 5] as [number, number, number, number]);
    const payload = (items: Record<number, [number, number, number, number][]>) => ({
      region: "eu",
      house: 11,
      days: Array.from({ length: 15 }, (_, i) => 1_699_920_000 + i * 86_400),
      fields: ["minp", "mkt", "med", "qty"],
      items,
    });
    client.historyByHouse = {
      12: payload({ 501: filled(1000) }),
      13: payload({ 501: filled(2000) }),
    };
    const deps = makeDeps(client);
    const res = await compareHousesTool.handler(deps, {
      region: "eu",
      realm: "pve",
      faction: "horde",
    });
    const houses = res.houses as Record<string, Record<string, unknown>>;
    expect(houses.chosen).toMatchObject({ faction: "horde", auction_cut_percent: 5 });
    expect(houses.compare).toMatchObject({ faction: "neutral", auction_cut_percent: 15 });
    for (const r of rowsOf(res)) {
      expect(r.auction_cut_percent).toBe(r.sell_faction === "neutral" ? 15 : 5);
    }
    expect(rowsOf(res).length).toBeGreaterThan(0);
  });
});

describe("mutation: cooldown-product materials are bought, never crafted (planner guard)", () => {
  test("Gold Bar as a NON-TOP material is bought (not smelted) with intermediates:any in craft_cost, shopping_list and crafting_profit", async () => {
    const deps = makeDeps(makeCooldownClient());

    const cost = await craftCostTool.handler(deps, {
      item: 8005,
      intermediates: "any",
      ...FULL_MARKET,
    });
    expect(materialsOf(cost)[0]).toMatchObject({ id: 3577, source: "buy", unit_price: 1000 });

    const list = await shoppingListTool.handler(makeDeps(makeCooldownClient()), {
      items: [{ item: 8005, quantity: 1 }],
      intermediates: "any",
      ...FULL_MARKET,
    });
    expect(materialsOf(list)[0]).toMatchObject({ id: 3577, source: "buy", unit_price: 1000 });
    expect(list.intermediate_crafts).toEqual([]);
    expect(list.total_cost).toBe(1000);

    const profit = await craftingProfitTool.handler(makeDeps(makeCooldownClient()), {
      intermediates: "any",
      limit: 200,
      ...FULL_MARKET,
    });
    const goldRow = rowsOf(profit).find((r) => (r.product as Record<string, unknown>).id === 8005);
    // Buying the Gold Bar costs 1000; smelting it would cost 100 (1x Raw Stuff).
    expect(goldRow).toMatchObject({ material_cost: 1000 });
  });
});
