import { describe, expect, test } from "bun:test";

import {
  buildCostContext,
  type CostLine,
  costForItem,
  craftBreakdown,
  flattenLeaves,
} from "../src/analysis/engine.ts";
import {
  auctionCutCopper,
  auctionCutPercent,
  plainRow,
  priceFromRow,
  saleProceedsCopper,
} from "../src/analysis/fees.ts";
import { planCrafts } from "../src/analysis/planner.ts";
import { listedDaysInWindow, thinSkipRule } from "../src/analysis/thin.ts";
import { VENDOR_BY_ITEM_ID } from "../src/data/vendor.ts";
import type { HouseHistorySnapshot, HouseItemRow, Recipe } from "../src/types.ts";
import { mulberry32 } from "./fake-upstream.ts";

function row(id: number, partial: Partial<HouseItemRow> = {}): HouseItemRow {
  return {
    id,
    bkey: "",
    sfx: "",
    name: `Item ${id}`,
    quality: 3,
    itemClass: 7,
    itemSubclass: 0,
    itemLevel: 10,
    requiredLevel: 1,
    minPriceCopper: null,
    marketValueCopper: null,
    medianCopper: null,
    quantity: 10,
    auctions: 1,
    ...partial,
  };
}

function recipe(
  productId: number,
  profession: string,
  reagents: ReadonlyArray<readonly [number, number]>,
  partial: Partial<Recipe> = {},
): Recipe {
  return {
    recipeId: null,
    spell: 9000 + productId,
    name: `Recipe ${productId}`,
    profession,
    productId,
    quantity: 1,
    reagents,
    taughtBy: [],
    skill: null,
    yellow: null,
    grey: null,
    ...partial,
  };
}

describe("auction fees", () => {
  test("faction houses take 5% and Blackwater 15%, cut rounded down, deposit never subtracted", () => {
    expect(auctionCutPercent("horde")).toBe(5);
    expect(auctionCutPercent("alliance")).toBe(5);
    expect(auctionCutPercent("neutral")).toBe(15);
    // Spec scenarios.
    expect(saleProceedsCopper(1000, "horde")).toBe(950);
    expect(saleProceedsCopper(1000, "neutral")).toBe(850);
    // Odd prices: floor(price * rate) in integer arithmetic.
    expect(auctionCutCopper(999, 5)).toBe(49);
    expect(saleProceedsCopper(999, "alliance")).toBe(950);
    expect(auctionCutCopper(999, 15)).toBe(149);
    expect(saleProceedsCopper(999, "neutral")).toBe(850);
    expect(auctionCutCopper(1, 5)).toBe(0);
    expect(saleProceedsCopper(1, "horde")).toBe(1);
  });

  test("price basis picks market, lowest or median from the plain row", () => {
    const plain = row(1, { minPriceCopper: 100, marketValueCopper: 200, medianCopper: 150 });
    expect(priceFromRow(plain, "lowest")).toBe(100);
    expect(priceFromRow(plain, "market")).toBe(200);
    expect(priceFromRow(plain, "median")).toBe(150);
    const suffixOnly = [
      row(2, { bkey: "bonus-1", sfx: "of the Bear", marketValueCopper: 5 }),
      row(2, { bkey: "bonus-2", sfx: "of the Tiger", marketValueCopper: 6 }),
    ];
    expect(plainRow(suffixOnly)).toBeUndefined();
    expect(plainRow([plain, ...suffixOnly])?.id).toBe(1);
  });
});

describe("craft engine", () => {
  test("vendor material is priced from the curated list, prorated and labelled; Thorium Bar is never vendor-priced", () => {
    expect(VENDOR_BY_ITEM_ID.has(12359)).toBe(false);
    const ctx = buildCostContext({
      rows: [
        row(3371, { name: "Empty Vial", marketValueCopper: 9999, quantity: 50 }),
        row(12359, { name: "Thorium Bar", marketValueCopper: 2400 }),
      ],
      recipes: [],
    });
    const vial = costForItem(ctx, 3371, 3);
    expect(vial.source).toBe("vendor");
    expect(vial.unitPriceCopper).toBe(4);
    expect(vial.costCopper).toBe(12);
    expect(vial.bundleSize).toBe(5);
    expect(vial.estimatedProrated).toBe(true);
    const wholeBundles = costForItem(ctx, 3371, 10);
    expect(wholeBundles.costCopper).toBe(40);
    expect(wholeBundles.estimatedProrated).toBe(false);
    const thorium = costForItem(ctx, 12359, 2);
    expect(thorium.source).toBe("buy");
    expect(thorium.costCopper).toBe(4800);
  });

  test("a caller override wins and is labelled as coming from the caller", () => {
    const ctx = buildCostContext({
      rows: [row(3371, { marketValueCopper: 9999 })],
      recipes: [],
      overrides: new Map([[3371, 777]]),
    });
    const line = costForItem(ctx, 3371, 2);
    expect(line.source).toBe("override");
    expect(line.unitPriceCopper).toBe(777);
    expect(line.costCopper).toBe(1554);
  });

  test("an intermediate is crafted only within the parent profession unless intermediates is any/none", () => {
    const rows = [
      row(100, { name: "Product", marketValueCopper: 100000 }),
      row(200, { name: "Intermediate", marketValueCopper: 1000 }),
      row(300, { name: "Raw", marketValueCopper: 10 }),
    ];
    const productRecipe = recipe(100, "alchemy", [[200, 1]]);
    const intermediateRecipe = recipe(200, "blacksmithing", [[300, 2]]);

    const same = buildCostContext({ rows, recipes: [productRecipe, intermediateRecipe] });
    const sameBreakdown = craftBreakdown(same, 100, 1);
    expect(sameBreakdown.found).toBe(true);
    if (!sameBreakdown.found) throw new Error("expected a breakdown");
    expect(sameBreakdown.materials[0]?.source).toBe("buy");
    expect(sameBreakdown.totalCopper).toBe(1000);

    const any = buildCostContext({
      rows,
      recipes: [productRecipe, intermediateRecipe],
      intermediates: "any",
    });
    const anyBreakdown = craftBreakdown(any, 100, 1);
    if (!anyBreakdown.found) throw new Error("expected a breakdown");
    expect(anyBreakdown.materials[0]?.source).toBe("craft");
    expect(anyBreakdown.materials[0]?.materials?.[0]?.costCopper).toBe(20);
    expect(anyBreakdown.totalCopper).toBe(20);

    const none = buildCostContext({
      rows,
      recipes: [productRecipe, recipe(200, "alchemy", [[300, 2]])],
      intermediates: "none",
    });
    const noneBreakdown = craftBreakdown(none, 100, 1);
    if (!noneBreakdown.found) throw new Error("expected a breakdown");
    expect(noneBreakdown.materials[0]?.source).toBe("buy");
    expect(noneBreakdown.totalCopper).toBe(1000);
  });

  test("recipes that feed each other terminate and are never costed from themselves", () => {
    const ctx = buildCostContext({
      rows: [row(300, { marketValueCopper: 10 })],
      recipes: [recipe(100, "alchemy", [[200, 1]]), recipe(200, "alchemy", [[100, 1]])],
    });
    const line = costForItem(ctx, 100, 1);
    expect(line.complete).toBe(false);
    expect(line.costCopper).toBeNull();
    const leaves = flattenLeaves(line);
    expect(leaves.some((leaf) => leaf.source === "unknown" && leaf.reason === "loop")).toBe(true);
    const breakdown = craftBreakdown(ctx, 100, 1);
    if (!breakdown.found) throw new Error("expected a breakdown");
    expect(breakdown.complete).toBe(false);
    expect(breakdown.totalCopper).toBeNull();
  });

  test("R1: a back edge forbids crafting only — override and buy still apply to ancestor items", () => {
    const loopRecipes = [recipe(100, "alchemy", [[200, 1]]), recipe(200, "alchemy", [[100, 1]])];
    const withOverride = buildCostContext({
      rows: [],
      recipes: loopRecipes,
      overrides: new Map([[100, 700]]),
    });
    const viaOverride = costForItem(withOverride, 200, 1);
    expect(viaOverride.source).toBe("craft");
    expect(viaOverride.complete).toBe(true);
    expect(viaOverride.costCopper).toBe(700);
    expect(viaOverride.materials?.[0]).toMatchObject({
      itemId: 100,
      source: "override",
      costCopper: 700,
    });
    // Seeded directly as an ancestor: override still wins over the loop guard.
    const seeded = costForItem(withOverride, 100, 2, { visited: new Set([100]) });
    expect(seeded).toMatchObject({ source: "override", costCopper: 1400, complete: true });

    const buyable = buildCostContext({
      rows: [row(100, { marketValueCopper: 900 })],
      recipes: loopRecipes,
    });
    const viaBuy = costForItem(buyable, 200, 1);
    expect(viaBuy.source).toBe("craft");
    expect(viaBuy.complete).toBe(true);
    expect(viaBuy.costCopper).toBe(900);
    expect(viaBuy.materials?.[0]).toMatchObject({ itemId: 100, source: "buy", costCopper: 900 });
    const seededBuy = costForItem(buyable, 100, 1, { visited: new Set([100]) });
    expect(seededBuy).toMatchObject({ source: "buy", costCopper: 900, complete: true });
  });

  test("a cooldown material is bought as an intermediate but can be the crafted top product", () => {
    const rows = [
      row(14342, { name: "Mooncloth", marketValueCopper: 8000 }),
      row(300, { name: "Raw", marketValueCopper: 10 }),
      row(400, { name: "Charm", marketValueCopper: 50000 }),
    ];
    const mooncloth = recipe(14342, "tailoring", [[300, 1]], { spell: 18560, name: "Mooncloth" });
    const user = recipe(400, "tailoring", [[14342, 1]]);
    const ctx = buildCostContext({ rows, recipes: [mooncloth, user] });
    const asMaterial = costForItem(ctx, 14342, 1, { profession: "tailoring" });
    expect(asMaterial.source).toBe("buy");
    expect(asMaterial.costCopper).toBe(8000);
    const breakdown = craftBreakdown(ctx, 400, 1);
    if (!breakdown.found) throw new Error("expected a breakdown");
    expect(breakdown.materials[0]?.source).toBe("buy");

    const top = craftBreakdown(ctx, 14342, 1);
    if (!top.found) throw new Error("expected a breakdown");
    expect(top.complete).toBe(true);
    expect(top.totalCopper).toBe(10);
  });

  test("yields round up to whole crafts with the leftover reported", () => {
    const ctx = buildCostContext({
      rows: [row(300, { marketValueCopper: 100 })],
      recipes: [recipe(500, "cooking", [[300, 2]], { quantity: 5 })],
    });
    const breakdown = craftBreakdown(ctx, 500, 7);
    if (!breakdown.found) throw new Error("expected a breakdown");
    expect(breakdown.crafts).toBe(2);
    expect(breakdown.producedQuantity).toBe(10);
    expect(breakdown.leftoverQuantity).toBe(3);
    expect(breakdown.materials[0]?.quantity).toBe(4);
    expect(breakdown.totalCopper).toBe(400);
  });

  test("a suffix-only product has no single price; the plain row wins when present", () => {
    const suffixOnly = buildCostContext({
      rows: [row(600, { bkey: "bonus-1", marketValueCopper: 5 })],
      recipes: [],
    });
    const unknown = costForItem(suffixOnly, 600, 1);
    expect(unknown.source).toBe("unknown");
    expect(unknown.reason).toBe("suffix_only_no_plain_row");
    expect(unknown.costCopper).toBeNull();

    const withPlain = buildCostContext({
      rows: [
        row(600, { bkey: "bonus-1", marketValueCopper: 5 }),
        row(600, { marketValueCopper: 420000 }),
      ],
      recipes: [],
    });
    const bought = costForItem(withPlain, 600, 1);
    expect(bought.source).toBe("buy");
    expect(bought.unitPriceCopper).toBe(420000);
  });

  test("a material nobody can supply is unknown, never zero, and the total is incomplete", () => {
    const ctx = buildCostContext({
      rows: [row(100, { marketValueCopper: 1000 })],
      recipes: [recipe(100, "alchemy", [[999, 2]])],
    });
    const breakdown = craftBreakdown(ctx, 100, 1);
    if (!breakdown.found) throw new Error("expected a breakdown");
    expect(breakdown.complete).toBe(false);
    expect(breakdown.totalCopper).toBeNull();
    expect(breakdown.materials[0]?.source).toBe("unknown");
  });
});

function historyWith(listedDays: number, itemId = 42): HouseHistorySnapshot {
  const start = 1_699_920_000;
  const days = Array.from({ length: 20 }, (_, i) => start + i * 86_400);
  const values = days.map((_, i) =>
    i >= days.length - listedDays
      ? { minPriceCopper: 100, marketValueCopper: 110, medianCopper: 105, quantity: 3 }
      : null,
  );
  return {
    days,
    fields: ["minp", "mkt", "med", "qty"],
    byItemId: new Map([[itemId, values]]),
  };
}

describe("thin markets", () => {
  test("listed days count only the last 14 days of the snapshot", () => {
    expect(listedDaysInWindow(historyWith(20), 42)).toBe(14);
    expect(listedDaysInWindow(historyWith(7), 42)).toBe(7);
    expect(listedDaysInWindow(historyWith(3), 42)).toBe(3);
    expect(listedDaysInWindow(historyWith(7), 999)).toBe(0);
    expect(listedDaysInWindow(undefined, 42)).toBe(0);
    // R3: a present value with quantity 0 is not a listed day.
    const zeroQty = historyWith(14);
    const zeroSnapshot: HouseHistorySnapshot = {
      ...zeroQty,
      byItemId: new Map([
        [
          42,
          zeroQty.days.map(() => ({
            minPriceCopper: 100,
            marketValueCopper: 110,
            medianCopper: 105,
            quantity: 0,
          })),
        ],
      ]),
    };
    expect(listedDaysInWindow(zeroSnapshot, 42)).toBe(0);
  });

  test("each default rule skips, and relaxing thresholds readmits the item", () => {
    const defaults = { minSoldPerDay: 1, minListedDays: 7 };
    expect(thinSkipRule(0.5, 14, defaults)).toBe("sold_per_day");
    expect(thinSkipRule(null, 14, defaults)).toBe("unknown_sales");
    expect(thinSkipRule(undefined, 14, defaults)).toBe("unknown_sales");
    expect(thinSkipRule(2, 3, defaults)).toBe("listed_days");
    expect(thinSkipRule(1, 7, defaults)).toBeNull();
    expect(thinSkipRule(2, 14, defaults)).toBeNull();
    // Relaxed: 0 sales threshold admits the rarely sold item and the unknown-sales item.
    expect(thinSkipRule(0.5, 14, { minSoldPerDay: 0, minListedDays: 7 })).toBeNull();
    expect(thinSkipRule(null, 14, { minSoldPerDay: 0, minListedDays: 7 })).toBeNull();
    expect(thinSkipRule(2, 14, { minSoldPerDay: 1, minListedDays: 0 })).toBeNull();
  });
});

describe("craft engine property", () => {
  test("seeded random recipe graphs terminate and are incomplete exactly when a leaf is unknown", () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      const rnd = mulberry32(seed * 7919);
      const itemIds = [101, 102, 103, 104, 105, 106, 107];
      const professions = ["alchemy", "blacksmithing"];
      const rows: HouseItemRow[] = [];
      const recipes: Recipe[] = [];
      let spell = 5000;
      for (const id of itemIds) {
        if (rnd() < 0.65) {
          const price = 10 + Math.floor(rnd() * 5000);
          rows.push(
            row(id, {
              marketValueCopper: rnd() < 0.85 ? price : null,
              minPriceCopper: price,
              medianCopper: price,
              quantity: 1 + Math.floor(rnd() * 20),
            }),
          );
        }
        const recipeCount = Math.floor(rnd() * 3);
        for (let k = 0; k < recipeCount; k += 1) {
          const reagentCount = 1 + Math.floor(rnd() * 2);
          const reagents: Array<readonly [number, number]> = [];
          for (let j = 0; j < reagentCount; j += 1) {
            reagents.push([
              itemIds[Math.floor(rnd() * itemIds.length)] as number,
              1 + Math.floor(rnd() * 3),
            ]);
          }
          recipes.push(
            recipe(id, professions[Math.floor(rnd() * professions.length)] as string, reagents, {
              spell: spell++,
              quantity: 1 + Math.floor(rnd() * 3),
            }),
          );
        }
      }
      const ctx = buildCostContext({
        rows,
        recipes,
        intermediates: seed % 3 === 0 ? "any" : "same",
        vendorById: new Map(),
      });
      const assertShape = (line: CostLine) => {
        const leaves = flattenLeaves(line);
        const leafComplete = leaves.every((leaf) => leaf.complete && leaf.costCopper !== null);
        expect(line.complete).toBe(leafComplete);
        if (line.complete) {
          // A complete craft's cost is exactly the sum of its leaves.
          const leafSum = leaves.reduce((sum, leaf) => sum + (leaf.costCopper as number), 0);
          if (line.source === "craft") expect(line.costCopper).toBe(leafSum);
          expect(line.costCopper).not.toBeNull();
        } else {
          expect(line.costCopper).toBeNull();
        }
      };
      for (const id of itemIds) {
        assertShape(costForItem(ctx, id, 1 + Math.floor(rnd() * 3)));
        const breakdown = craftBreakdown(ctx, id, 1 + Math.floor(rnd() * 3));
        if (breakdown.found) {
          const tree: CostLine = {
            itemId: id,
            quantity: breakdown.quantity,
            source: "craft",
            unitPriceCopper: null,
            costCopper: breakdown.totalCopper,
            complete: breakdown.complete,
            materials: breakdown.materials,
          };
          assertShape(tree);
        }
      }
    }
  });
});

describe("planner property (random graphs incl. cycles)", () => {
  test("conservation per item, no phantom materials, complete exactly when nothing unknown", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const rnd = mulberry32(seed * 104729);
      const itemIds = [201, 202, 203, 204, 205, 206, 207];
      const professions = ["alchemy", "blacksmithing"];
      const rows: HouseItemRow[] = [];
      const recipes: Recipe[] = [];
      let spell = 7000;
      for (const id of itemIds) {
        if (rnd() < 0.65) {
          const price = 10 + Math.floor(rnd() * 5000);
          rows.push(
            row(id, {
              marketValueCopper: rnd() < 0.85 ? price : null,
              minPriceCopper: price,
              medianCopper: price,
              quantity: 1 + Math.floor(rnd() * 20),
            }),
          );
        }
        const recipeCount = Math.floor(rnd() * 3);
        for (let k = 0; k < recipeCount; k += 1) {
          const reagentCount = 1 + Math.floor(rnd() * 2);
          const reagents: Array<readonly [number, number]> = [];
          for (let j = 0; j < reagentCount; j += 1) {
            reagents.push([
              itemIds[Math.floor(rnd() * itemIds.length)] as number,
              1 + Math.floor(rnd() * 3),
            ]);
          }
          recipes.push(
            recipe(id, professions[Math.floor(rnd() * professions.length)] as string, reagents, {
              spell: spell++,
              quantity: 1 + Math.floor(rnd() * 3),
            }),
          );
        }
      }
      const craftable = itemIds.filter((id) => recipes.some((r) => r.productId === id));
      if (craftable.length === 0) continue;
      const requestCount = 1 + Math.floor(rnd() * Math.min(3, craftable.length));
      const shuffled = [...craftable].sort(() => rnd() - 0.5);
      const requests = shuffled.slice(0, requestCount).map((itemId) => ({
        itemId,
        quantity: 1 + Math.floor(rnd() * 3),
      }));
      const ctx = buildCostContext({
        rows,
        recipes,
        intermediates: seed % 3 === 0 ? "any" : seed % 3 === 1 ? "same" : "none",
        vendorById: new Map(),
      });
      const plan = planCrafts(ctx, { requests });
      expect(plan.missingTopItemId).toBeUndefined();

      const requestedMap = new Map(requests.map((r) => [r.itemId, r.quantity]));
      const consumed = new Map<number, number>();
      const produced = new Map<number, number>();
      for (const craft of plan.crafts) {
        produced.set(craft.itemId, (produced.get(craft.itemId) ?? 0) + craft.producedQuantity);
        expect(craft.producedQuantity).toBe(craft.crafts * (craft.recipe.quantity as number));
        for (const [reagentId, reagentQty] of craft.recipe.reagents) {
          consumed.set(reagentId, (consumed.get(reagentId) ?? 0) + reagentQty * craft.crafts);
        }
      }
      const bought = new Map<number, number>();
      const unknownQty = new Map<number, number>();
      let unknownTotal = 0;
      for (const leaf of plan.leaves) {
        expect(leaf.quantity).toBeGreaterThan(0);
        if (leaf.source === "unknown") {
          unknownQty.set(leaf.itemId, (unknownQty.get(leaf.itemId) ?? 0) + leaf.quantity);
          unknownTotal += leaf.quantity;
        } else {
          bought.set(leaf.itemId, (bought.get(leaf.itemId) ?? 0) + leaf.quantity);
        }
      }
      const universe = new Set([
        ...consumed.keys(),
        ...produced.keys(),
        ...bought.keys(),
        ...unknownQty.keys(),
        ...requestedMap.keys(),
      ]);
      for (const itemId of universe) {
        const leftover = plan.leftoverByItem.get(itemId) ?? 0;
        expect(leftover).toBeGreaterThanOrEqual(0);
        expect(
          (produced.get(itemId) ?? 0) + (bought.get(itemId) ?? 0) + (unknownQty.get(itemId) ?? 0),
        ).toBe((consumed.get(itemId) ?? 0) + (requestedMap.get(itemId) ?? 0) + leftover);
        if ((bought.get(itemId) ?? 0) + (unknownQty.get(itemId) ?? 0) > 0) {
          // No phantom materials: every leaf item is consumed or requested.
          expect((consumed.get(itemId) ?? 0) + (requestedMap.get(itemId) ?? 0)).toBeGreaterThan(0);
        }
        const records = plan.crafts.filter((craft) => craft.itemId === itemId);
        if (records.length > 0) {
          expect(records.reduce((sum, r) => sum + r.leftoverQuantity, 0)).toBe(leftover);
          for (const record of records) {
            if (record.leftoverQuantity > 0) {
              expect(record.leftoverQuantity).toBeLessThan(record.recipe.quantity as number);
            }
          }
        } else {
          expect(leftover).toBe(0);
        }
      }
      expect(plan.complete).toBe(unknownTotal === 0);
      if (plan.complete) {
        expect(plan.totalCopper).toBe(
          plan.leaves.reduce((sum, leaf) => sum + (leaf.costCopper as number), 0),
        );
        // Executable: from bought materials only, every listed craft
        // can run in some order with all inputs available (catches a
        // craft feeding its own input chain).
        const inventory = new Map(bought);
        const runs = plan.crafts.map((craft) => ({
          itemId: craft.itemId,
          recipe: craft.recipe,
          left: craft.crafts,
          yieldQuantity: craft.recipe.quantity as number,
        }));
        let progress = true;
        while (progress && runs.some((run) => run.left > 0)) {
          progress = false;
          for (const run of runs) {
            while (
              run.left > 0 &&
              run.recipe.reagents.every(([rid, rq]) => (inventory.get(rid) ?? 0) >= rq)
            ) {
              for (const [rid, rq] of run.recipe.reagents) {
                inventory.set(rid, (inventory.get(rid) ?? 0) - rq);
              }
              inventory.set(run.itemId, (inventory.get(run.itemId) ?? 0) + run.yieldQuantity);
              run.left -= 1;
              progress = true;
            }
          }
        }
        expect(runs.every((run) => run.left === 0)).toBe(true);
        for (const [itemId, qty] of requestedMap) {
          expect(inventory.get(itemId) ?? 0).toBeGreaterThanOrEqual(qty);
        }
      } else {
        expect(plan.totalCopper).toBeNull();
      }
      // Tree lines sum to the total (single-request plan with tree).
      const firstRequest = requests[0] as { itemId: number; quantity: number };
      const treePlan = planCrafts(ctx, {
        requests: [firstRequest],
        buildTreeForItemId: firstRequest.itemId,
      });
      if (treePlan.complete) {
        const sumLeaves = (lines: readonly CostLine[]): number =>
          lines.reduce(
            (sum, line) =>
              sum +
              (line.source === "craft" ? sumLeaves(line.materials ?? []) : (line.costCopper ?? 0)),
            0,
          );
        const expectedTotal = treePlan.totalCopper as number;
        expect(sumLeaves(treePlan.tree?.materials ?? [])).toBe(expectedTotal);
        expect(treePlan.tree?.costCopper).toBe(expectedTotal);
      }
    }
  });
});
