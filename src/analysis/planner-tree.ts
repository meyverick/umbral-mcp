import type { Recipe } from "../types.ts";
import {
  type CostContext,
  type CostLine,
  type CostSource,
  plainPrice,
  type RecipeRef,
  roundHalfUpDiv,
} from "./engine.ts";

export const TOP_KEY = "__top__";
export const ANY_KEY = "__any__";

export type BucketDecision =
  | { kind: "top" | "craft"; recipe: Recipe; crafts: number }
  | { kind: "direct"; source: "override" | "vendor" | "buy"; unitPriceCopper: number }
  | { kind: "unknown"; reason: string }
  | { kind: "pool"; recipe?: Recipe };

export interface CraftRecordState {
  recipe: Recipe;
  crafts: number;
}

export interface LateFulfillment {
  consumerItemId: number;
  consumerSpell: number;
  quantity: number;
  boughtQuantity: number;
  source?: "override" | "vendor" | "buy";
  unitPriceCopper?: number;
  reason?: string;
}

export interface ItemState {
  buckets: Map<string, number>;
  decisions: Map<string, BucketDecision>;
  pool: number;
  totalDemand: number;
  craftRecords: CraftRecordState[];
  lateFulfillments: LateFulfillment[];
  topRecipe?: Recipe;
  topCrafts?: number;
}

function recipeRefOf(recipe: Recipe): RecipeRef {
  return {
    recipeId: recipe.recipeId,
    spell: recipe.spell,
    name: recipe.name,
    profession: recipe.profession,
    yieldQuantity: recipe.quantity as number,
  };
}

export function aggregateLeaves(ctx: CostContext, leaves: CostLine[]): CostLine[] {
  const groups = new Map<string, CostLine[]>();
  for (const leaf of leaves) {
    const key = [
      leaf.itemId,
      leaf.source,
      leaf.unitPriceCopper ?? "",
      leaf.bundleSize ?? "",
      leaf.listedQuantity ?? "",
      leaf.reason ?? "",
    ].join("|");
    const group = groups.get(key) ?? [];
    group.push(leaf);
    groups.set(key, group);
  }
  const aggregated: CostLine[] = [];
  for (const group of groups.values()) {
    const first = group[0] as CostLine;
    const quantity = group.reduce((sum, line) => sum + line.quantity, 0);
    if (first.source === "unknown") {
      aggregated.push({ ...first, quantity });
      continue;
    }
    let costCopper: number;
    let buyQuantity = first.buyQuantity;
    let checkoutCostCopper = first.checkoutCostCopper;
    if (first.source === "vendor") {
      const vendor = ctx.vendorById.get(first.itemId);
      costCopper = vendor
        ? roundHalfUpDiv(vendor.purchasePriceCopper * quantity, vendor.bundleSize)
        : (first.unitPriceCopper as number) * quantity;
      if (vendor) {
        buyQuantity = Math.ceil(quantity / vendor.bundleSize) * vendor.bundleSize;
        checkoutCostCopper = Math.ceil(quantity / vendor.bundleSize) * vendor.purchasePriceCopper;
      }
    } else {
      costCopper = (first.unitPriceCopper as number) * quantity;
    }
    aggregated.push({ ...first, quantity, costCopper, buyQuantity, checkoutCostCopper });
  }
  aggregated.sort(
    (a, b) => a.itemId - b.itemId || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0),
  );
  return aggregated;
}

export function buildTree(
  ctx: CostContext,
  states: ReadonlyMap<number, ItemState>,
  rootItemId: number,
  rootQuantity: number,
): CostLine {
  const allocated = new Set<number>([rootItemId]);
  // Vendor prorated costs are allocated cumulatively across occurrences
  // so tree leaf costs telescope to the aggregated leaf total exactly
  // (per-occurrence rounding could drift by a copper).
  const vendorCum = new Map<number, { qty: number; cost: number }>();
  const vendorCostFor = (itemId: number, quantity: number): number => {
    const vendor = ctx.vendorById.get(itemId);
    if (!vendor) return 0;
    const current = vendorCum.get(itemId) ?? { qty: 0, cost: 0 };
    const nextCost = roundHalfUpDiv(
      vendor.purchasePriceCopper * (current.qty + quantity),
      vendor.bundleSize,
    );
    vendorCum.set(itemId, { qty: current.qty + quantity, cost: nextCost });
    return nextCost - current.cost;
  };

  const sharedLine = (itemId: number, quantity: number, state: ItemState | undefined): CostLine => {
    const recipe = state?.craftRecords[0]?.recipe;
    return {
      itemId,
      quantity,
      source: "craft" as CostSource,
      unitPriceCopper: null,
      costCopper: 0,
      complete: true,
      crafts: 0,
      producedQuantity: quantity,
      leftoverQuantity: 0,
      ...(recipe ? { recipe: recipeRefOf(recipe) } : {}),
      materials: [],
      shared: true,
    };
  };

  const buildCraftNode = (
    itemId: number,
    quantityNeeded: number,
    recipe: Recipe,
    crafts: number,
  ): CostLine => {
    const materials = recipe.reagents.flatMap(([childId, reagentQty]) =>
      buildOccurrences(childId, reagentQty * crafts, recipe.profession, itemId, recipe.spell),
    );
    const complete = materials.every((line) => line.complete && line.costCopper !== null);
    const producedQuantity = crafts * (recipe.quantity as number);
    return {
      itemId,
      quantity: quantityNeeded,
      source: "craft",
      unitPriceCopper: null,
      costCopper: complete
        ? materials.reduce((sum, line) => sum + (line.costCopper as number), 0)
        : null,
      complete,
      crafts,
      producedQuantity,
      leftoverQuantity: producedQuantity - quantityNeeded,
      recipe: recipeRefOf(recipe),
      materials,
    };
  };

  const lateQueues = new Map<string, LateFulfillment[]>();
  const takeLateFulfillment = (
    itemId: number,
    consumerItemId: number,
    consumerSpell: number,
    quantity: number,
  ): LateFulfillment | undefined => {
    const queueKey = `${itemId}|${consumerItemId}|${consumerSpell}`;
    let queue = lateQueues.get(queueKey);
    if (!queue) {
      queue = (states.get(itemId)?.lateFulfillments ?? []).filter(
        (f) => f.consumerItemId === consumerItemId && f.consumerSpell === consumerSpell,
      );
      lateQueues.set(queueKey, queue);
    }
    const index = queue.findIndex((f) => f.quantity === quantity);
    if (index < 0) return undefined;
    return queue.splice(index, 1)[0];
  };

  const buildOccurrences = (
    itemId: number,
    quantity: number,
    consumerProfession: string,
    consumerItemId: number,
    consumerSpell: number,
  ): CostLine[] => {
    const state = states.get(itemId);
    // Back-edge purchases recorded by the planner take precedence over
    // bucket decisions: they are what the total actually paid for, and
    // every purchase must appear in the tree exactly once.
    const fulfillment = takeLateFulfillment(itemId, consumerItemId, consumerSpell, quantity);
    if (fulfillment) {
      if (fulfillment.boughtQuantity > 0 && fulfillment.source) {
        const line: CostLine = {
          itemId,
          quantity: fulfillment.boughtQuantity,
          source: fulfillment.source,
          unitPriceCopper: fulfillment.unitPriceCopper ?? null,
          costCopper: (fulfillment.unitPriceCopper ?? 0) * fulfillment.boughtQuantity,
          complete: true,
        };
        if (fulfillment.source === "vendor") {
          const vendor = ctx.vendorById.get(itemId);
          if (vendor) {
            line.bundleSize = vendor.bundleSize;
            line.bundlePriceCopper = vendor.purchasePriceCopper;
            line.buyQuantity =
              Math.ceil(fulfillment.boughtQuantity / vendor.bundleSize) * vendor.bundleSize;
            line.checkoutCostCopper =
              Math.ceil(fulfillment.boughtQuantity / vendor.bundleSize) *
              vendor.purchasePriceCopper;
            line.estimatedProrated =
              fulfillment.boughtQuantity % vendor.bundleSize !== 0 ||
              vendor.purchasePriceCopper % vendor.bundleSize !== 0;
            line.costCopper = vendorCostFor(itemId, fulfillment.boughtQuantity);
          }
        }
        if (fulfillment.source === "buy") {
          const plain = plainPrice(ctx, itemId);
          if (plain.row) line.listedQuantity = plain.row.quantity;
        }
        return [line];
      }
      return [
        {
          itemId,
          quantity: fulfillment.quantity,
          source: "unknown",
          unitPriceCopper: null,
          costCopper: null,
          complete: false,
          reason: fulfillment.reason ?? "no_price",
        },
      ];
    }
    const key = ctx.intermediates === "same" ? consumerProfession : ANY_KEY;
    const decision = state?.decisions.get(key);
    if (!decision) {
      return [sharedLine(itemId, quantity, state)];
    }
    if (decision.kind === "pool") {
      return [sharedLine(itemId, quantity, state)];
    }
    if (decision.kind === "top" || decision.kind === "craft") {
      if (allocated.has(itemId)) return [sharedLine(itemId, quantity, state)];
      allocated.add(itemId);
      return [buildCraftNode(itemId, quantity, decision.recipe, decision.crafts)];
    }
    if (decision.kind === "direct") {
      const line: CostLine = {
        itemId,
        quantity,
        source: decision.source,
        unitPriceCopper: decision.unitPriceCopper,
        costCopper: decision.unitPriceCopper * quantity,
        complete: true,
      };
      if (decision.source === "vendor") {
        const vendor = ctx.vendorById.get(itemId);
        if (vendor) {
          line.bundleSize = vendor.bundleSize;
          line.bundlePriceCopper = vendor.purchasePriceCopper;
          line.buyQuantity = Math.ceil(quantity / vendor.bundleSize) * vendor.bundleSize;
          line.checkoutCostCopper =
            Math.ceil(quantity / vendor.bundleSize) * vendor.purchasePriceCopper;
          line.estimatedProrated =
            quantity % vendor.bundleSize !== 0 ||
            vendor.purchasePriceCopper % vendor.bundleSize !== 0;
          line.costCopper = vendorCostFor(itemId, quantity);
        }
      }
      if (decision.source === "buy") {
        const plain = plainPrice(ctx, itemId);
        if (plain.row) line.listedQuantity = plain.row.quantity;
      }
      return [line];
    }
    return [
      {
        itemId,
        quantity,
        source: "unknown",
        unitPriceCopper: null,
        costCopper: null,
        complete: false,
        reason: "reason" in decision ? decision.reason : "no_price",
      },
    ];
  };

  const rootState = states.get(rootItemId) as ItemState;
  const rootRecipe = rootState.topRecipe as Recipe;
  const rootCrafts =
    rootState.topCrafts ?? Math.ceil(rootQuantity / (rootRecipe.quantity as number));
  return buildCraftNode(rootItemId, rootQuantity, rootRecipe, rootCrafts);
}
