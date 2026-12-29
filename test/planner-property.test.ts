import { describe, expect, test } from "bun:test";

import { buildCostContext, type CostLine } from "../src/analysis/engine.ts";
import { planCrafts } from "../src/analysis/planner.ts";
import type { HouseItemRow, Recipe } from "../src/types.ts";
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

describe("planner property (random graphs incl. cycles)", () => {
  test("conservation per item, no phantom materials, complete exactly when nothing unknown", () => {
    for (let seed = 1; seed <= 1000; seed += 1) {
      const rnd = mulberry32(seed * 104729);
      // Includes self-loops (reagents drawn from the same pool) and the
      // vendor items 3371 (Empty Vial), 3030 (Razor Arrow), 6217 (Copper Rod).
      const itemIds = [201, 202, 203, 204, 205, 206, 207, 3371, 3030, 6217];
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
      const overrides = new Map<number, number>();
      for (const id of itemIds) {
        if (rnd() < 0.15) overrides.set(id, 5 + Math.floor(rnd() * 5000));
      }
      const ctx = buildCostContext({
        rows,
        recipes,
        intermediates: seed % 3 === 0 ? "any" : seed % 3 === 1 ? "same" : "none",
        overrides,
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
        // can run in SOME order with all inputs available (catches a
        // craft feeding its own input chain). Search over orders: a
        // greedy fixed order can strand a runnable plan (a craft that
        // consumes a scarce input must sometimes run before another).
        const runList = plan.crafts.map((craft) => ({
          itemId: craft.itemId,
          recipe: craft.recipe,
          yieldQuantity: craft.recipe.quantity as number,
          maxRuns: craft.crafts,
        }));
        const totalRuns = runList.reduce((sum, run) => sum + run.maxRuns, 0);
        const spent = new Array<number>(runList.length).fill(0);
        const seenStates = new Set<string>();
        const runAll = (
          inventory: Map<number, number>,
          done: number,
        ): Map<number, number> | null => {
          if (done >= totalRuns) return inventory;
          const stateKey = `${spent.join(",")}|${[...inventory.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([k, v]) => `${k}:${v}`)
            .join(",")}`;
          if (seenStates.has(stateKey)) return null;
          seenStates.add(stateKey);
          for (let i = 0; i < runList.length; i += 1) {
            const run = runList[i] as (typeof runList)[number];
            if ((spent[i] as number) >= run.maxRuns) continue;
            if (!run.recipe.reagents.every(([rid, rq]) => (inventory.get(rid) ?? 0) >= rq)) {
              continue;
            }
            const next = new Map(inventory);
            for (const [rid, rq] of run.recipe.reagents) {
              next.set(rid, (next.get(rid) ?? 0) - rq);
            }
            next.set(run.itemId, (next.get(run.itemId) ?? 0) + run.yieldQuantity);
            spent[i] = (spent[i] as number) + 1;
            const solved = runAll(next, done + 1);
            spent[i] = (spent[i] as number) - 1;
            if (solved) return solved;
          }
          return null;
        };
        const finalInventory = runAll(new Map(bought), 0);
        expect(finalInventory).not.toBeNull();
        if (finalInventory) {
          for (const [itemId, qty] of requestedMap) {
            expect(finalInventory.get(itemId) ?? 0).toBeGreaterThanOrEqual(qty);
          }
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
