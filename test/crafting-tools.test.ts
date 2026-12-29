import { describe, expect, test } from "bun:test";

import { formatCopper } from "../src/format.ts";
import { craftCostTool } from "../src/tools/craft-cost.ts";
import { priceCheckTool } from "../src/tools/price-check.ts";
import { shoppingListTool } from "../src/tools/shopping-list.ts";
import { makeCraftClient, materialsOf, recipeRow } from "./crafting-fixture.ts";
import { errorOf, FakeUpstream, FULL_MARKET, makeDeps, rowsOf } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

describe("umbral_craft_cost", () => {
  test("breaks down cheapest sources: buy, vendor prorated, and a same-profession craft", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftCostTool.handler(deps, { item: 7001, ...FULL_MARKET });
    expect(res.complete).toBe(true);
    expect(res.crafts).toBe(1);
    expect(res.price_basis).toBe("market");
    expect(res.auction_cut_percent).toBe(5);
    const materials = materialsOf(res);
    expect(materials.map((m) => [m.id, m.source])).toEqual([
      [7002, "buy"],
      [3371, "vendor"],
      [7003, "craft"],
    ]);
    expect(materials[0]).toMatchObject({
      quantity: 2,
      unit_price: 1000,
      cost: 2000,
      listed_quantity: 5,
    });
    expect(materials[1]).toMatchObject({
      quantity: 3,
      unit_price: 4,
      cost: 12,
      bundle_size: 5,
      bundle_price: 20,
      bundle_price_text: "20c",
      estimated_prorated: true,
    });
    const intermediate = materials[2] as Record<string, unknown>;
    expect(intermediate.cost).toBe(400);
    const nested = intermediate.materials as Array<Record<string, unknown>>;
    expect(nested[0]).toMatchObject({ id: 7004, quantity: 4, source: "buy", cost: 400 });
    expect(res.total_cost).toBe(2412);
    expect(res.total_cost_text).toBe(formatCopper(2412));
    // Vendor checkout: 3 vials prorated as 12, but bought as one 5-pack for 20.
    expect(res.total_checkout_cost).toBe(2420);
    expect(res.total_checkout_cost_text).toBe(formatCopper(2420));
    expect(res.notes).toEqual([
      "Vendor prices are base prices; reputation discounts are not applied.",
    ]);
    expect(materials[1]).toMatchObject({ buy_quantity: 5, checkout_cost: 20 });
  });

  test("warns with the listed count when more units are needed than listed", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftCostTool.handler(deps, { item: 7001, quantity: 3, ...FULL_MARKET });
    const materials = materialsOf(res);
    expect(materials[0]).toMatchObject({ quantity: 6, listed_quantity: 5 });
    expect(materials[0]?.warnings).toEqual(["quantity_exceeds_listed"]);
  });

  test("intermediates none buys the intermediate; a caller override is used and labelled", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftCostTool.handler(deps, {
      item: 7001,
      ...FULL_MARKET,
      intermediates: "none",
      price_overrides: [{ item: 7002, price: 123 }],
    });
    const materials = materialsOf(res);
    expect(materials[0]).toMatchObject({ source: "override", unit_price: 123, cost: 246 });
    expect(materials[2]).toMatchObject({ source: "buy", unit_price: 5000, cost: 5000 });
    expect(res.total_cost).toBe(246 + 12 + 5000);
  });

  test("resolves an exact item name in the house and refuses partial names", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftCostTool.handler(deps, { item: "Profit Potion", ...FULL_MARKET });
    expect((res.item as Record<string, unknown>).id).toBe(7001);
    const err = await errorOf(craftCostTool.handler(deps, { item: "profit", ...FULL_MARKET }));
    expect(err.code).toBe("ambiguous_item");
  });

  test("an item with no recipe is not_found; a looping recipe pair finishes incomplete", async () => {
    const deps = makeDeps(makeCraftClient());
    const noRecipe = await errorOf(craftCostTool.handler(deps, { item: 7004, ...FULL_MARKET }));
    expect(noRecipe.code).toBe("not_found");
    const loop = await craftCostTool.handler(deps, { item: 7007, ...FULL_MARKET });
    expect(loop.complete).toBe(false);
    expect(loop.total_cost).toBeNull();
    expect(JSON.stringify(loop)).toContain('"loop"');
  });

  test("unknown material: line unknown, total incomplete and null, never zero", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftCostTool.handler(deps, { item: 7010, ...FULL_MARKET });
    expect(res.complete).toBe(false);
    expect(res.total_cost).toBeNull();
    expect(materialsOf(res)[0]).toMatchObject({ id: 7005, source: "unknown", reason: "no_price" });
    expect(res.notes).toEqual([
      "Total is incomplete: unknown materials are never counted as zero.",
    ]);
  });

  test("cooldown material is bought; the cooldown top product is marked with its hours in minutes", async () => {
    const deps = makeDeps(makeCraftClient());
    const charm = await craftCostTool.handler(deps, { item: 7011, ...FULL_MARKET });
    expect(materialsOf(charm)[0]).toMatchObject({
      id: 14342,
      source: "buy",
      unit_price: 8000,
      cooldown_minutes: 5700,
    });
    const mooncloth = await craftCostTool.handler(deps, { item: 14342, ...FULL_MARKET });
    expect(mooncloth.cooldown_minutes).toBe(5700);
    expect(mooncloth.complete).toBe(true);
    expect(mooncloth.total_cost).toBe(100);
  });
});

describe("umbral_shopping_list", () => {
  test("shared materials combine once with summed quantities and per-product crafts", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await shoppingListTool.handler(deps, {
      items: [
        { item: 7001, quantity: 1 },
        { item: 7009, quantity: 5 },
        { item: 7006, quantity: 2 },
      ],
      ...FULL_MARKET,
    });
    expect(res.complete).toBe(true);
    const products = res.products as Array<Record<string, unknown>>;
    expect(products.map((p) => [p.id, p.crafts, p.produced_quantity, p.leftover_quantity])).toEqual(
      [
        [7001, 1, 1, 0],
        [7009, 1, 5, 0],
        [7006, 2, 2, 0],
      ],
    );
    const materials = materialsOf(res);
    expect(materials.map((m) => [m.id, m.quantity, m.cost])).toEqual([
      [3371, 3, 12],
      [7002, 2, 2000],
      [7004, 8, 800],
    ]);
    expect(res.total_cost).toBe(2812);
  });

  test("recipes that make several round up: 7 wanted from yield 5 is 2 crafts and 3 left over", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await shoppingListTool.handler(deps, {
      items: [{ item: 7009, quantity: 7 }],
      ...FULL_MARKET,
    });
    const products = res.products as Array<Record<string, unknown>>;
    expect(products[0]).toMatchObject({ crafts: 2, produced_quantity: 10, leftover_quantity: 3 });
    expect(materialsOf(res)[0]).toMatchObject({ id: 7004, quantity: 4, cost: 400 });
    expect(res.total_cost).toBe(400);
  });

  test("intermediate demand is netted across products before rounding (lead probe)", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({ id: 9003, name: "Leaf", mkt: 10, minp: 10, med: 10, qty: 100, sold_per_day: 2 }),
      itemRow({
        id: 9001,
        name: "Product A",
        mkt: 5000,
        minp: 5000,
        med: 5000,
        qty: 10,
        sold_per_day: 2,
      }),
      itemRow({
        id: 9002,
        name: "Product B",
        mkt: 5000,
        minp: 5000,
        med: 5000,
        qty: 10,
        sold_per_day: 2,
      }),
    ];
    client.recipesOverride = [
      recipeRow({ spell: 301, name: "Product A", product: 9001, reagents: [[9005, 1]] }),
      recipeRow({ spell: 302, name: "Product B", product: 9002, reagents: [[9005, 1]] }),
      recipeRow({
        spell: 303,
        name: "Intermediate X",
        product: 9005,
        qty: 5,
        reagents: [[9003, 4]],
      }),
    ];
    const deps = makeDeps(client);
    const res = await shoppingListTool.handler(deps, {
      items: [
        { item: 9001, quantity: 1 },
        { item: 9002, quantity: 1 },
      ],
      ...FULL_MARKET,
    });
    // One craft of X (yield 5) covers both products: 4 leaves, cost 40, 3 X left over.
    expect(materialsOf(res)).toEqual([
      expect.objectContaining({ id: 9003, quantity: 4, cost: 40 }),
    ]);
    expect(res.total_cost).toBe(40);
    const crafts = res.intermediate_crafts as Array<Record<string, unknown>>;
    expect(crafts).toHaveLength(1);
    expect(crafts[0]).toMatchObject({
      id: 9005,
      crafts: 1,
      produced_quantity: 5,
      leftover_quantity: 3,
    });
    const firstCraft = crafts[0] as Record<string, unknown>;
    expect((firstCraft.recipe as Record<string, unknown>).spell).toBe(303);
  });

  test("an unknown leaf makes the shopping total incomplete and null", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await shoppingListTool.handler(deps, {
      items: [{ item: 7010, quantity: 1 }],
      ...FULL_MARKET,
    });
    expect(res.complete).toBe(false);
    expect(res.total_cost).toBeNull();
    expect(materialsOf(res)[0]).toMatchObject({ id: 7005, source: "unknown" });
  });
});

describe("umbral_price_check", () => {
  test("mixed list: known totals sum, unpriced (incl. suffix-only) listed separately", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await priceCheckTool.handler(deps, {
      items: [
        { item: 7001, quantity: 2 },
        { item: 7005, quantity: 1 },
        { item: 7006, quantity: 1 },
      ],
      ...FULL_MARKET,
    });
    const rows = rowsOf(res);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 7001,
      source: "buy",
      unit_price: 10000,
      total: 20000,
      listed_quantity: 20,
    });
    expect(res.known_total).toBe(20000);
    expect(res.known_count).toBe(1);
    expect(res.unpriced_count).toBe(2);
    const unpriced = res.unpriced as Array<Record<string, unknown>>;
    expect(unpriced.map((u) => u.id)).toEqual([7005, 7006]);
  });

  test("price_basis lowest and caller overrides change the line source and total", async () => {
    const deps = makeDeps(makeCraftClient());
    const lowest = await priceCheckTool.handler(deps, {
      items: [{ item: 7001, quantity: 1 }],
      ...FULL_MARKET,
      price_basis: "lowest",
    });
    expect(rowsOf(lowest)[0]?.unit_price).toBe(9000);

    const overridden = await priceCheckTool.handler(deps, {
      items: [{ item: 7005, quantity: 3 }],
      ...FULL_MARKET,
      price_overrides: [{ item: 7005, price: 777 }],
    });
    expect(rowsOf(overridden)[0]).toMatchObject({
      id: 7005,
      source: "override",
      unit_price: 777,
      total: 2331,
    });
    expect(overridden.known_total).toBe(2331);
    expect(overridden.unpriced).toEqual([]);
  });

  test("R2: vendor price wins when cheaper (house price kept), and a vendor-only item is priced", async () => {
    const deps = makeDeps(makeCraftClient());
    const vial = await priceCheckTool.handler(deps, {
      items: [{ item: 3371, quantity: 3 }],
      ...FULL_MARKET,
    });
    expect(rowsOf(vial)[0]).toMatchObject({
      id: 3371,
      source: "vendor",
      unit_price: 4,
      total: 12,
      bundle_price: 20,
      bundle_price_text: "20c",
      bundle_size: 5,
      estimated_prorated: true,
      house_unit_price: 9999,
      listed_quantity: 50,
    });
    expect(vial.known_total).toBe(12);
    expect(rowsOf(vial)[0]).toMatchObject({ buy_quantity: 5, checkout_cost: 20 });
    expect(vial.notes).toEqual([
      "Vendor prices are base prices; reputation discounts are not applied.",
    ]);

    const salt = await priceCheckTool.handler(deps, {
      items: [{ item: 4289, quantity: 2 }],
      ...FULL_MARKET,
    });
    expect(rowsOf(salt)[0]).toMatchObject({
      id: 4289,
      name: "Salt",
      source: "vendor",
      unit_price: 50,
      total: 100,
      bundle_price: 50,
      bundle_size: 1,
      buy_quantity: 2,
      checkout_cost: 100,
    });
    expect(rowsOf(salt)[0]).not.toHaveProperty("house_unit_price");
    expect(salt.unpriced).toEqual([]);
  });

  test("quantity above listed warns with the listed count", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await priceCheckTool.handler(deps, {
      items: [{ item: 7002, quantity: 6 }],
      ...FULL_MARKET,
    });
    expect(rowsOf(res)[0]).toMatchObject({ listed_quantity: 5 });
    expect(rowsOf(res)[0]?.warnings).toEqual(["quantity_exceeds_listed"]);
  });
});
