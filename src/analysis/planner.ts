// One pure craft planner behind umbral_craft_cost, umbral_shopping_list
// and umbral_crafting_profit. It replaces per-branch recursion with a
// single demand pass over the candidate recipe graph:
//
//   1. Walk the candidate recipe graph from the requested/demanded
//      items and order items parents-before-children (topological
//      order over the condensation; recipe cycles are leftovers,
//      processed in DFS preorder). A back edge — demand addressed to
//      an item that is already final — can never be crafted along
//      that path: it is served from the item's craft leftover first,
//      then bought directly, or reported unknown.
//   2. Each item is then decided exactly once, when its demand is
//      final: requested units and part demand merge into one item
//      state, split into consumer buckets (the top request, then one
//      bucket per demanding profession in `same` mode, one shared
//      bucket otherwise). Crafting a bucket rounds up to whole
//      yields once, on the bucket remainder after earlier leftovers
//      (the forced top craft first) have covered what they can. In
//      `same` mode a recipe may only craft for consumers of its own
//      profession; other consumers buy, unless an earlier craft's
//      leftover already covers them.
//   3. Leaves (buy/vendor/override/unknown quantities) and craft
//      records are the outputs; money totals are sums of leaf costs,
//      so a craft's cost is exactly the leaves under it. Nothing is
//      emitted that no listed craft or request consumes.
//
// For the craft-cost tree, a part shared between branches is shown in
// full (with its subtree) at its first branch in depth-first order
// and at zero cost (`shared: true`) at later branches, so tree line
// costs still sum to the request total.

import { cooldownForSpell, hasCooldownProduct } from "../data/cooldowns.ts";
import type { Recipe } from "../types.ts";
import {
  type CostContext,
  type CostLine,
  costForItem,
  craftBreakdown,
  flattenLeaves,
  plainPrice,
  roundHalfUpDiv,
} from "./engine.ts";

export interface PlanRequestInput {
  itemId: number;
  quantity: number;
}

export interface PlanDemandInput {
  itemId: number;
  quantity: number;
  consumerProfession: string;
}

export interface PlannedCraftRecord {
  itemId: number;
  recipe: Recipe;
  crafts: number;
  producedQuantity: number;
  leftoverQuantity: number;
}

export interface PlanTopInfo {
  recipe: Recipe;
  crafts: number;
  producedQuantity: number;
  leftoverQuantity: number;
}

export interface CraftPlan {
  complete: boolean;
  totalCopper: number | null;
  /** Total with vendor lines at whole-pack checkout cost; null when incomplete. */
  totalCheckoutCopper: number | null;
  leaves: CostLine[];
  crafts: PlannedCraftRecord[];
  leftoverByItem: ReadonlyMap<number, number>;
  topByItem: ReadonlyMap<number, PlanTopInfo>;
  tree?: CostLine;
  missingTopItemId?: number;
}

import { ANY_KEY, aggregateLeaves, buildTree, type ItemState, TOP_KEY } from "./planner-tree.ts";

export function planCrafts(
  ctx: CostContext,
  input: {
    requests?: readonly PlanRequestInput[];
    demands?: readonly PlanDemandInput[];
    buildTreeForItemId?: number;
  },
): CraftPlan {
  const requests = new Map<number, number>();
  for (const request of input.requests ?? []) {
    requests.set(request.itemId, (requests.get(request.itemId) ?? 0) + request.quantity);
  }
  for (const itemId of requests.keys()) {
    if ((ctx.recipesByProduct.get(itemId) ?? []).length === 0) {
      return {
        complete: false,
        totalCopper: null,
        totalCheckoutCopper: null,
        leaves: [],
        crafts: [],
        leftoverByItem: new Map(),
        topByItem: new Map(),
        missingTopItemId: itemId,
      };
    }
  }

  const states = new Map<number, ItemState>();
  const stateOf = (itemId: number): ItemState => {
    let state = states.get(itemId);
    if (!state) {
      state = {
        buckets: new Map(),
        decisions: new Map(),
        pool: 0,
        totalDemand: 0,
        craftRecords: [],
        lateFulfillments: [],
      };
      states.set(itemId, state);
    }
    return state;
  };
  const addDemand = (itemId: number, consumerKey: string, quantity: number): void => {
    const state = stateOf(itemId);
    state.buckets.set(consumerKey, (state.buckets.get(consumerKey) ?? 0) + quantity);
    state.totalDemand += quantity;
  };
  for (const [itemId, quantity] of requests) addDemand(itemId, TOP_KEY, quantity);
  for (const demand of input.demands ?? []) {
    addDemand(
      demand.itemId,
      ctx.intermediates === "same" ? demand.consumerProfession : ANY_KEY,
      demand.quantity,
    );
  }

  // Top recipes are chosen once per requested item (cheapest complete
  // candidate by the engine's contextual estimates, deterministic).
  const topRecipeByItem = new Map<number, Recipe>();
  for (const [itemId, quantity] of requests) {
    const breakdown = craftBreakdown(ctx, itemId, quantity);
    if (breakdown.found) topRecipeByItem.set(itemId, breakdown.recipe);
  }

  // ---- Candidate graph order: parents before children -----------------
  const topItems = new Set(requests.keys());
  const candidateEdges = (itemId: number): number[] => {
    if (ctx.intermediates === "none" && !topItems.has(itemId)) return [];
    if (hasCooldownProduct(itemId) && !topItems.has(itemId)) return [];
    const out = new Set<number>();
    for (const recipe of ctx.recipesByProduct.get(itemId) ?? []) {
      for (const [reagentId] of recipe.reagents) out.add(reagentId);
    }
    return [...out].sort((a, b) => a - b);
  };
  const roots: number[] = [
    ...requests.keys(),
    ...(input.demands ?? []).map((demand) => demand.itemId),
  ];
  const reachable: number[] = [];
  const reachableSet = new Set<number>();
  const queue = [...roots];
  while (queue.length > 0) {
    const itemId = queue.shift() as number;
    if (reachableSet.has(itemId)) continue;
    reachableSet.add(itemId);
    reachable.push(itemId);
    for (const childId of candidateEdges(itemId)) {
      if (!reachableSet.has(childId)) queue.push(childId);
    }
  }
  const indegree = new Map<number, number>(reachable.map((itemId) => [itemId, 0]));
  for (const itemId of reachable) {
    for (const childId of candidateEdges(itemId)) {
      if (reachableSet.has(childId)) indegree.set(childId, (indegree.get(childId) ?? 0) + 1);
    }
  }
  const order: number[] = [];
  const ready = reachable.filter((itemId) => (indegree.get(itemId) ?? 0) === 0);
  while (ready.length > 0) {
    const itemId = ready.shift() as number;
    order.push(itemId);
    for (const childId of candidateEdges(itemId)) {
      if (!reachableSet.has(childId)) continue;
      const next = (indegree.get(childId) ?? 0) - 1;
      indegree.set(childId, next);
      if (next === 0) ready.push(childId);
    }
  }
  if (order.length < reachable.length) {
    // Recipe cycles: append the rest in DFS preorder from the roots.
    const seen = new Set(order);
    const visit = (itemId: number): void => {
      if (seen.has(itemId) || !reachableSet.has(itemId)) return;
      seen.add(itemId);
      order.push(itemId);
      for (const childId of candidateEdges(itemId)) visit(childId);
    };
    for (const root of roots) visit(root);
    for (const itemId of reachable) visit(itemId);
  }

  // ---- Decisions --------------------------------------------------------
  const leaves: CostLine[] = [];
  const processed = new Set<number>();
  let selfLate: Array<{ itemId: number; quantity: number; consumerSpell: number }> = [];

  const pushLeaf = (line: CostLine): void => {
    leaves.push(line);
  };

  const directOption = (
    itemId: number,
    quantity: number,
  ): {
    source: "override" | "vendor" | "buy";
    unitPriceCopper: number;
    costCopper: number;
  } | null => {
    const override = ctx.overrides.get(itemId);
    if (override !== undefined) {
      return { source: "override", unitPriceCopper: override, costCopper: override * quantity };
    }
    const options: Array<{
      source: "vendor" | "buy";
      unitPriceCopper: number;
      costCopper: number;
    }> = [];
    const vendor = ctx.vendorById.get(itemId);
    if (vendor) {
      options.push({
        source: "vendor",
        unitPriceCopper: vendor.purchasePriceCopper / vendor.bundleSize,
        costCopper: roundHalfUpDiv(vendor.purchasePriceCopper * quantity, vendor.bundleSize),
      });
    }
    const plain = plainPrice(ctx, itemId);
    if (plain.row && plain.price !== null) {
      options.push({
        source: "buy",
        unitPriceCopper: plain.price,
        costCopper: plain.price * quantity,
      });
    }
    if (options.length === 0) return null;
    options.sort((a, b) => a.costCopper - b.costCopper);
    return options[0] as {
      source: "override" | "vendor" | "buy";
      unitPriceCopper: number;
      costCopper: number;
    };
  };

  const unknownReason = (itemId: number, loopTainted: boolean): string => {
    if (loopTainted) return "loop";
    if (hasCooldownProduct(itemId)) return "cooldown_must_be_bought";
    if (plainPrice(ctx, itemId).suffixOnly) return "suffix_only_no_plain_row";
    return "no_price";
  };

  const leafFromDirect = (
    itemId: number,
    quantity: number,
    direct: { source: "override" | "vendor" | "buy"; unitPriceCopper: number; costCopper: number },
  ): CostLine => {
    const line: CostLine = {
      itemId,
      quantity,
      source: direct.source,
      unitPriceCopper: direct.unitPriceCopper,
      costCopper: direct.costCopper,
      complete: true,
    };
    if (direct.source === "vendor") {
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
      }
    }
    if (direct.source === "buy") {
      const plain = plainPrice(ctx, itemId);
      if (plain.row) line.listedQuantity = plain.row.quantity;
    }
    return line;
  };

  // Back-edge demand (addressed to an item already final, i.e. inside
  // that item's own input chain through a recipe cycle) is NEVER met
  // from the item's craft output or leftover: the craft's own spare
  // output must not feed its input. It is bought directly
  // (override/vendor/house) or reported unknown, and recorded so the
  // craft-cost tree can show the purchase.
  const lateDemand = (
    itemId: number,
    quantity: number,
    consumerItemId: number,
    consumerSpell: number,
  ): void => {
    const state = stateOf(itemId);
    state.totalDemand += quantity;
    const direct = directOption(itemId, quantity);
    if (direct) {
      pushLeaf(leafFromDirect(itemId, quantity, direct));
      state.lateFulfillments.push({
        consumerItemId,
        consumerSpell,
        quantity,
        boughtQuantity: quantity,
        source: direct.source,
        unitPriceCopper: direct.unitPriceCopper,
      });
    } else {
      const reason = unknownReason(itemId, false);
      pushLeaf({
        itemId,
        quantity,
        source: "unknown",
        unitPriceCopper: null,
        costCopper: null,
        complete: false,
        reason,
      });
      state.lateFulfillments.push({
        consumerItemId,
        consumerSpell,
        quantity,
        boughtQuantity: 0,
        reason,
      });
    }
  };

  const expandChildren = (fromItemId: number, recipe: Recipe, crafts: number): void => {
    const childKey = ctx.intermediates === "same" ? recipe.profession : ANY_KEY;
    for (const [childId, reagentQty] of recipe.reagents) {
      const quantity = reagentQty * crafts;
      if (childId === fromItemId) {
        selfLate.push({ itemId: childId, quantity, consumerSpell: recipe.spell });
      } else if (processed.has(childId)) {
        lateDemand(childId, quantity, fromItemId, recipe.spell);
      } else {
        addDemand(childId, childKey, quantity);
      }
    }
  };

  const addCraftRecord = (state: ItemState, recipe: Recipe, crafts: number): void => {
    const existing = state.craftRecords.find((record) => record.recipe.spell === recipe.spell);
    if (existing) existing.crafts += crafts;
    else state.craftRecords.push({ recipe, crafts });
  };

  type BucketOutcome =
    | { kind: "craft"; recipe: Recipe; crafts: number }
    | { kind: "direct"; source: "override" | "vendor" | "buy"; unitPriceCopper: number }
    | { kind: "unknown"; reason: string };

  const decideBucket = (itemId: number, remaining: number, bucketKey: string): BucketOutcome => {
    const override = ctx.overrides.get(itemId);
    if (override !== undefined) {
      return { kind: "direct", source: "override", unitPriceCopper: override };
    }
    const direct = directOption(itemId, remaining);
    let candidates: Recipe[] = [];
    if (ctx.intermediates !== "none" && !hasCooldownProduct(itemId)) {
      const recipes = ctx.recipesByProduct.get(itemId) ?? [];
      candidates = recipes.filter((recipe) => {
        if (recipe.quantity === null || cooldownForSpell(recipe.spell)) return false;
        if (ctx.intermediates === "same") return recipe.profession === bucketKey;
        return true;
      });
    }
    interface Estimate {
      recipe: Recipe;
      crafts: number;
      complete: boolean;
      loopTainted: boolean;
      costCopper: number | null;
    }
    const estimates: Estimate[] = candidates.map((recipe) => {
      const crafts = Math.ceil(remaining / (recipe.quantity as number));
      const childLines = recipe.reagents.map(([childId, reagentQty]) =>
        costForItem(ctx, childId, reagentQty * crafts, {
          profession: ctx.intermediates === "same" ? recipe.profession : null,
          visited: new Set([itemId]),
        }),
      );
      const childLeaves = childLines.flatMap((line) => flattenLeaves(line));
      const complete = childLines.every((line) => line.complete && line.costCopper !== null);
      return {
        recipe,
        crafts,
        complete,
        loopTainted: childLeaves.some((leaf) => leaf.reason === "loop"),
        costCopper: complete
          ? childLines.reduce((sum, line) => sum + (line.costCopper as number), 0)
          : null,
      };
    });
    const completeCrafts = estimates.filter((estimate) => estimate.complete);
    if (direct && completeCrafts.length === 0) {
      return { kind: "direct", source: direct.source, unitPriceCopper: direct.unitPriceCopper };
    }
    if (completeCrafts.length > 0) {
      completeCrafts.sort((a, b) => (a.costCopper as number) - (b.costCopper as number));
      const best = completeCrafts[0] as Estimate;
      if (!direct || (best.costCopper as number) < direct.costCopper) {
        return { kind: "craft", recipe: best.recipe, crafts: best.crafts };
      }
      return { kind: "direct", source: direct.source, unitPriceCopper: direct.unitPriceCopper };
    }
    const incomplete = estimates.filter((estimate) => !estimate.loopTainted);
    const firstIncomplete = incomplete[0];
    if (firstIncomplete) {
      return { kind: "craft", recipe: firstIncomplete.recipe, crafts: firstIncomplete.crafts };
    }
    if (direct) {
      return { kind: "direct", source: direct.source, unitPriceCopper: direct.unitPriceCopper };
    }
    return {
      kind: "unknown",
      reason: unknownReason(
        itemId,
        estimates.some((estimate) => estimate.loopTainted),
      ),
    };
  };

  for (const itemId of order) {
    const state = stateOf(itemId);
    selfLate = [];
    // Bucket order: the forced top craft first, then buckets whose
    // preliminary decision (ignoring pool) is to craft — their
    // leftovers must exist before buy-only buckets consume pool —
    // then the remaining buckets. Execution re-decides each bucket on
    // its remainder after pool coverage.
    const allBucketKeys = [...state.buckets.keys()];
    const prelimKind = new Map<string, string>();
    for (const key of allBucketKeys) {
      if (key === TOP_KEY) continue;
      prelimKind.set(key, decideBucket(itemId, state.buckets.get(key) as number, key).kind);
    }
    const bucketKeys = [...allBucketKeys].sort((a, b) => {
      const rank = (key: string): number =>
        key === TOP_KEY ? 0 : prelimKind.get(key) === "craft" ? 1 : 2;
      return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
    });
    for (const bucketKey of bucketKeys) {
      const quantity = state.buckets.get(bucketKey) as number;
      if (bucketKey === TOP_KEY) {
        const recipe = topRecipeByItem.get(itemId) as Recipe;
        const crafts = Math.ceil(quantity / (recipe.quantity as number));
        state.topRecipe = recipe;
        state.topCrafts = crafts;
        state.pool += crafts * (recipe.quantity as number) - quantity;
        addCraftRecord(state, recipe, crafts);
        state.decisions.set(bucketKey, { kind: "top", recipe, crafts });
        expandChildren(itemId, recipe, crafts);
        continue;
      }
      const covered = Math.min(state.pool, quantity);
      state.pool -= covered;
      const remaining = quantity - covered;
      if (remaining <= 0) {
        state.decisions.set(bucketKey, {
          kind: "pool",
          recipe: state.craftRecords[0]?.recipe,
        });
        continue;
      }
      const outcome = decideBucket(itemId, remaining, bucketKey);
      if (outcome.kind === "craft") {
        const produced = outcome.crafts * (outcome.recipe.quantity as number);
        state.pool += produced - remaining;
        addCraftRecord(state, outcome.recipe, outcome.crafts);
        state.decisions.set(bucketKey, {
          kind: "craft",
          recipe: outcome.recipe,
          crafts: outcome.crafts,
        });
        expandChildren(itemId, outcome.recipe, outcome.crafts);
      } else if (outcome.kind === "direct") {
        const direct = directOption(itemId, remaining) ?? {
          source: outcome.source,
          unitPriceCopper: outcome.unitPriceCopper,
          costCopper: outcome.unitPriceCopper * remaining,
        };
        pushLeaf(leafFromDirect(itemId, remaining, direct));
        state.decisions.set(bucketKey, {
          kind: "direct",
          source: outcome.source,
          unitPriceCopper: outcome.unitPriceCopper,
        });
      } else {
        pushLeaf({
          itemId,
          quantity: remaining,
          source: "unknown",
          unitPriceCopper: null,
          costCopper: null,
          complete: false,
          reason: outcome.reason,
        });
        state.decisions.set(bucketKey, { kind: "unknown", reason: outcome.reason });
      }
    }
    processed.add(itemId);
    for (const late of selfLate) lateDemand(late.itemId, late.quantity, itemId, late.consumerSpell);
    selfLate = [];
  }

  // ---- Aggregate leaves, craft records, totals --------------------------
  const aggregatedLeaves = aggregateLeaves(ctx, leaves);
  const complete = aggregatedLeaves.every((leaf) => leaf.complete);
  const totalCopper = complete
    ? aggregatedLeaves.reduce((sum, leaf) => sum + (leaf.costCopper as number), 0)
    : null;

  const crafts: PlannedCraftRecord[] = [];
  const leftoverByItem = new Map<number, number>();
  for (const itemId of [...states.keys()].sort((a, b) => a - b)) {
    const state = states.get(itemId) as ItemState;
    leftoverByItem.set(itemId, state.pool);
    state.craftRecords.forEach((record, index) => {
      const producedQuantity = record.crafts * (record.recipe.quantity as number);
      crafts.push({
        itemId,
        recipe: record.recipe,
        crafts: record.crafts,
        producedQuantity,
        leftoverQuantity: index === state.craftRecords.length - 1 ? state.pool : 0,
      });
    });
  }

  const topByItem = new Map<number, PlanTopInfo>();
  for (const [itemId, quantity] of requests) {
    const state = states.get(itemId) as ItemState;
    const recipe = topRecipeByItem.get(itemId) as Recipe;
    const craftsTop = state.topCrafts ?? Math.ceil(quantity / (recipe.quantity as number));
    topByItem.set(itemId, {
      recipe,
      crafts: craftsTop,
      producedQuantity: craftsTop * (recipe.quantity as number),
      leftoverQuantity: (state.topCrafts ?? 0) * (recipe.quantity as number) - quantity,
    });
  }

  const totalCheckoutCopper = complete
    ? aggregatedLeaves.reduce(
        (sum, leaf) =>
          sum +
          (leaf.source === "vendor"
            ? (leaf.checkoutCostCopper as number)
            : (leaf.costCopper as number)),
        0,
      )
    : null;
  const plan: CraftPlan = {
    complete,
    totalCopper,
    totalCheckoutCopper,
    leaves: aggregatedLeaves,
    crafts,
    leftoverByItem,
    topByItem,
  };

  if (input.buildTreeForItemId !== undefined) {
    plan.tree = buildTree(
      ctx,
      states,
      input.buildTreeForItemId,
      requests.get(input.buildTreeForItemId) ?? 0,
    );
  }
  return plan;
}
