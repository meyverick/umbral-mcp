import { describe, expect, test } from "bun:test";

import { craftingProfitTool } from "../src/tools/crafting-profit.ts";
import { historyPayload, makeCraftClient, recipeRow } from "./crafting-fixture.ts";
import { errorOf, FakeUpstream, FULL_MARKET, makeDeps, rowsOf } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

describe("umbral_crafting_profit", () => {
  test("alchemy ranks by profit with proceeds after the cut, margin, sales and counted exclusions", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftingProfitTool.handler(deps, {
      profession: "alchemy",
      ...FULL_MARKET,
    });
    expect(res.auction_cut_percent).toBe(5);
    expect(res.notes).toEqual([
      "Sales per day figures are region-wide estimates.",
      "daily_potential ignores cooldowns: a cooldown craft can be made far less often than it sells.",
      "Vendor prices are base prices; reputation discounts are not applied.",
    ]);
    const rows = rowsOf(res);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      name: "Profit Potion",
      product_price: 10000,
      proceeds: 9500,
      material_cost: 2412,
      profit: 7088,
      margin_percent: 74.61,
      sales_per_day: 3,
      listed_days_last_14: 14,
    });
    expect(rows[0]?.daily_potential).toBe(21264);
    expect(rows[0]?.product).toMatchObject({ id: 7001 });
    expect(rows[1]).toMatchObject({ name: "Intermediate", profit: 4350 });
    const excluded = res.excluded as Record<string, number>;
    // Loop A/B have no product price; Suffix Thing is suffix-only.
    expect(excluded.missing_product_price).toBe(3);
    // Mystery Potion needs the unpriced 7005.
    expect(excluded.missing_material_price).toBe(1);
  });

  test("Blackwater proceeds use the 15% cut and say so", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftingProfitTool.handler(deps, {
      profession: "alchemy",
      region: "eu",
      realm: "pve",
      faction: "neutral",
    });
    expect(res.auction_cut_percent).toBe(15);
    expect(rowsOf(res)[0]).toMatchObject({ proceeds: 8500, profit: 6088 });
  });

  test("cooldown scope only ranks Mooncloth for tailoring and marks its cooldown", async () => {
    const deps = makeDeps(makeCraftClient());
    const only = await craftingProfitTool.handler(deps, {
      profession: "tailoring",
      cooldown: "only",
      ...FULL_MARKET,
    });
    const rows = rowsOf(only);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Mooncloth",
      cooldown_minutes: 5700,
      cooldown_group: null,
      profit: 7500,
    });

    const none = await craftingProfitTool.handler(deps, {
      profession: "tailoring",
      cooldown: "none",
      ...FULL_MARKET,
    });
    expect(rowsOf(none).map((r) => r.name)).toEqual(["Mooncloth Charm"]);
  });

  test("min_profit filters with a counted filtered_out; rank_by margin reorders", async () => {
    const deps = makeDeps(makeCraftClient());
    const filtered = await craftingProfitTool.handler(deps, {
      profession: "alchemy",
      min_profit: 7000,
      ...FULL_MARKET,
    });
    expect(rowsOf(filtered).map((r) => r.name)).toEqual(["Profit Potion"]);
    expect((filtered.excluded as Record<string, number>).filtered_out).toBe(1);

    const byMargin = await craftingProfitTool.handler(deps, {
      profession: "alchemy",
      rank_by: "margin",
      ...FULL_MARKET,
    });
    // Intermediate: 4350 / 4750 = 91.58% beats Profit Potion's 74.61%.
    expect(rowsOf(byMargin)[0]).toMatchObject({ name: "Intermediate", margin_percent: 91.58 });
  });

  test("thin markets: rarely sold and unknown-sales products are skipped by default and counted, readmitted when relaxed", async () => {
    const rare = makeDeps(makeCraftClient({ soldPerDay7009: 0.5 }));
    const skipped = await craftingProfitTool.handler(rare, {
      profession: "cooking",
      ...FULL_MARKET,
    });
    expect(rowsOf(skipped)).toHaveLength(0);
    expect((skipped.excluded as Record<string, number>).thin_sold_per_day).toBe(1);

    const relaxed = await craftingProfitTool.handler(rare, {
      profession: "cooking",
      min_sold_per_day: 0,
      ...FULL_MARKET,
    });
    expect(rowsOf(relaxed)[0]).toMatchObject({ name: "Yield Cake", sales_per_day: 0.5 });

    const unknownSales = makeDeps(makeCraftClient({ soldPerDay7009: null }));
    const skippedUnknown = await craftingProfitTool.handler(unknownSales, {
      profession: "cooking",
      ...FULL_MARKET,
    });
    expect((skippedUnknown.excluded as Record<string, number>).thin_unknown_sales).toBe(1);
    const admitted = await craftingProfitTool.handler(unknownSales, {
      profession: "cooking",
      min_sold_per_day: 0,
      ...FULL_MARKET,
    });
    expect(rowsOf(admitted)[0]).toMatchObject({ sales_per_day: null, daily_potential: null });
  });

  test("thin markets: fewer than 7 listed days in the last 14 skips by default", async () => {
    const deps = makeDeps(makeCraftClient({ listedDays7009: 3 }));
    const skipped = await craftingProfitTool.handler(deps, {
      profession: "cooking",
      ...FULL_MARKET,
    });
    expect(rowsOf(skipped)).toHaveLength(0);
    expect((skipped.excluded as Record<string, number>).thin_listed_days).toBe(1);

    const relaxed = await craftingProfitTool.handler(deps, {
      profession: "cooking",
      min_listed_days: 3,
      ...FULL_MARKET,
    });
    expect(rowsOf(relaxed)[0]).toMatchObject({ name: "Yield Cake", listed_days_last_14: 3 });
  });

  test("per-craft yield math: proceeds cover the whole yield, daily potential is per unit, Blackwater and margin ranking", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({
        id: 8001,
        name: "Yield Five",
        mkt: 1000,
        minp: 1000,
        med: 1000,
        qty: 50,
        sold_per_day: 10,
      }),
      itemRow({
        id: 8002,
        name: "Expensive Mat",
        mkt: 2000,
        minp: 2000,
        med: 2000,
        qty: 50,
        sold_per_day: 10,
      }),
      itemRow({
        id: 8003,
        name: "Yield Two Hundred",
        mkt: 1000,
        minp: 1000,
        med: 1000,
        qty: 50,
        sold_per_day: 10,
      }),
      itemRow({
        id: 8004,
        name: "Yield One",
        mkt: 1000,
        minp: 1000,
        med: 1000,
        qty: 50,
        sold_per_day: 10,
      }),
      itemRow({
        id: 8005,
        name: "Cheap Mat",
        mkt: 100,
        minp: 100,
        med: 100,
        qty: 50,
        sold_per_day: 10,
      }),
    ];
    client.recipesOverride = [
      recipeRow({
        spell: 201,
        name: "Yield Five",
        profession: "cooking",
        product: 8001,
        qty: 5,
        reagents: [[8002, 1]],
      }),
      recipeRow({
        spell: 202,
        name: "Yield Two Hundred",
        profession: "cooking",
        product: 8003,
        qty: 200,
        reagents: [[8002, 90]],
      }),
      recipeRow({
        spell: 203,
        name: "Yield One",
        profession: "cooking",
        product: 8004,
        qty: 1,
        reagents: [[8005, 1]],
      }),
    ];
    client.houseHistoryOverride = historyPayload({ 8001: 14, 8003: 14, 8004: 14 });
    const deps = makeDeps(client);

    const res = await craftingProfitTool.handler(deps, { profession: "cooking", ...FULL_MARKET });
    const byId = new Map(
      rowsOf(res).map((row) => [(row.product as Record<string, unknown>).id as number, row]),
    );
    // Lead probe: yield 5, unit 1000, material 2000, Alliance.
    expect(byId.get(8001)).toMatchObject({
      product_price: 1000,
      product_quantity: 5,
      proceeds: 4750,
      material_cost: 2000,
      profit: 2750,
      daily_potential: 5500,
      margin_percent: 57.89,
    });
    expect(byId.get(8003)).toMatchObject({
      product_quantity: 200,
      proceeds: 190000,
      profit: 10000,
    });
    expect(byId.get(8004)).toMatchObject({ proceeds: 950, profit: 850, margin_percent: 89.47 });

    const blackwater = await craftingProfitTool.handler(deps, {
      profession: "cooking",
      region: "eu",
      realm: "pve",
      faction: "neutral",
    });
    const bwById = new Map(
      rowsOf(blackwater).map((row) => [(row.product as Record<string, unknown>).id as number, row]),
    );
    expect(bwById.get(8001)).toMatchObject({ proceeds: 4250, profit: 2250, daily_potential: 4500 });

    const byMargin = await craftingProfitTool.handler(deps, {
      profession: "cooking",
      rank_by: "margin",
      ...FULL_MARKET,
    });
    expect(rowsOf(byMargin).map((row) => (row.product as Record<string, unknown>).id)).toEqual([
      8004, 8001, 8003,
    ]);
  });

  test("recipes that make no item are counted as no_item_product, not missing prices", async () => {
    const deps = makeDeps(makeCraftClient());
    const res = await craftingProfitTool.handler(deps, {
      profession: "enchanting",
      ...FULL_MARKET,
    });
    expect(rowsOf(res)).toHaveLength(0);
    const excluded = res.excluded as Record<string, number>;
    expect(excluded.no_item_product).toBe(1);
    expect(excluded.missing_product_price).toBe(0);
    expect(excluded.missing_material_price).toBe(0);
  });

  test("an unknown profession is a validation error naming the supported values", async () => {
    const deps = makeDeps(makeCraftClient());
    const err = await errorOf(
      craftingProfitTool.handler(deps, { profession: "bogus", ...FULL_MARKET }),
    );
    expect(err.code).toBe("validation");
    expect(err.message).toContain("alchemy");
  });
});
