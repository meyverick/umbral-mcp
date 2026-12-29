// Cheapest-source craft engine (design decision 7): pure functions over
// typed snapshots. For each material the cheapest complete source wins:
// caller override first (the caller asserted that price), then vendor,
// auction buy and craft are compared by cost. Intermediates are crafted
// only within the parent recipe's profession by default (`same`), never
// when `intermediates` is `none`, and in any profession when `any`.
// Cooldown products are bought, never crafted as intermediates. A
// visited set breaks recipe loops and depth is capped at 10, so the
// engine always terminates; an item whose price cannot be determined
// is `unknown` (never zero) and makes every total containing it
// incomplete (null).

import { cooldownForSpell, hasCooldownProduct } from "../data/cooldowns.ts";
import { VENDOR_BY_ITEM_ID, type VendorEntry } from "../data/vendor.ts";
import { UmbralError } from "../errors.ts";
import type { HouseItemRow, Recipe } from "../types.ts";
import { type PriceBasis, plainRow, priceFromRow } from "./fees.ts";

export type IntermediatesMode = "same" | "none" | "any";
export type CostSource = "override" | "vendor" | "buy" | "craft" | "unknown";

export const MAX_CRAFT_DEPTH = 10;

export interface RecipeRef {
  recipeId: number | null;
  spell: number;
  name: string;
  profession: string;
  /** Units produced per craft (the recipe's yield). */
  yieldQuantity: number;
}

export interface CostLine {
  itemId: number;
  /** Units of this item the parent needs (for craft lines: units wanted). */
  quantity: number;
  source: CostSource;
  /** Per-unit price for direct sources (override/vendor/buy); null otherwise. */
  unitPriceCopper: number | null;
  /** Total cost for `quantity` units; null when unknown/incomplete. Never 0 for unknown. */
  costCopper: number | null;
  complete: boolean;
  /** Buy lines: units listed in the house (plain row quantity). */
  listedQuantity?: number;
  /** Vendor lines: units per vendor bundle. */
  bundleSize?: number;
  /** Vendor lines: copper price of one whole bundle (cost is computed from it). */
  bundlePriceCopper?: number;
  /** Vendor lines: units to buy at checkout (quantity rounded up to whole packs). */
  buyQuantity?: number;
  /** Vendor lines: checkout cost of whole packs (packs x bundle price). */
  checkoutCostCopper?: number;
  /** Vendor lines: cost is prorated per unit, not whole bundles. */
  estimatedProrated?: boolean;
  crafts?: number;
  producedQuantity?: number;
  leftoverQuantity?: number;
  recipe?: RecipeRef;
  /** Craft lines: child lines scaled to `crafts` crafts. */
  materials?: CostLine[];
  /** Unknown lines: machine-readable reason. */
  reason?: string;
  /** Tree lines only: this occurrence is supplied by a craft shown in full at its first occurrence. */
  shared?: boolean;
}

export interface CostContext {
  rowsById: ReadonlyMap<number, readonly HouseItemRow[]>;
  recipesByProduct: ReadonlyMap<number, readonly Recipe[]>;
  priceBasis: PriceBasis;
  intermediates: IntermediatesMode;
  overrides: ReadonlyMap<number, number>;
  vendorById: ReadonlyMap<number, VendorEntry>;
  cache: Map<string, CostLine>;
}

export function compareRecipes(a: Recipe, b: Recipe): number {
  if (a.profession !== b.profession) return a.profession < b.profession ? -1 : 1;
  const aName = a.name.toLowerCase();
  const bName = b.name.toLowerCase();
  if (aName !== bName) return aName < bName ? -1 : 1;
  if (a.recipeId === null && b.recipeId !== null) return 1;
  if (a.recipeId !== null && b.recipeId === null) return -1;
  if (a.recipeId !== null && b.recipeId !== null && a.recipeId !== b.recipeId) {
    return a.recipeId - b.recipeId;
  }
  return a.spell - b.spell;
}

export function buildCostContext(input: {
  rows: readonly HouseItemRow[];
  recipes: readonly Recipe[];
  priceBasis?: PriceBasis;
  intermediates?: IntermediatesMode;
  overrides?: ReadonlyMap<number, number>;
  vendorById?: ReadonlyMap<number, VendorEntry>;
}): CostContext {
  const rowsById = new Map<number, HouseItemRow[]>();
  for (const row of input.rows) {
    const list = rowsById.get(row.id) ?? [];
    list.push(row);
    rowsById.set(row.id, list);
  }
  const recipesByProduct = new Map<number, Recipe[]>();
  for (const recipe of input.recipes) {
    if (recipe.productId === null || recipe.quantity === null) continue;
    const list = recipesByProduct.get(recipe.productId) ?? [];
    list.push(recipe);
    recipesByProduct.set(recipe.productId, list);
  }
  for (const list of recipesByProduct.values()) list.sort(compareRecipes);
  return {
    rowsById,
    recipesByProduct,
    priceBasis: input.priceBasis ?? "market",
    intermediates: input.intermediates ?? "same",
    overrides: input.overrides ?? new Map(),
    vendorById: input.vendorById ?? VENDOR_BY_ITEM_ID,
    cache: new Map(),
  };
}

/** round(numerator / denominator), half up, in integer arithmetic. */
export function roundHalfUpDiv(numerator: number, denominator: number): number {
  if (
    !Number.isSafeInteger(numerator) ||
    !Number.isSafeInteger(denominator) ||
    numerator < 0 ||
    denominator < 1
  ) {
    throw new UmbralError(
      "validation",
      `roundHalfUpDiv needs a non-negative integer numerator and a positive denominator; got ${numerator}/${denominator}.`,
    );
  }
  const num = BigInt(numerator);
  const den = BigInt(denominator);
  const quotient = num / den;
  const remainder = num % den;
  return Number(remainder * 2n >= den ? quotient + 1n : quotient);
}

export interface PlainPrice {
  row: HouseItemRow | undefined;
  price: number | null;
  suffixOnly: boolean;
}

/** Basis price from the plain row; suffix-only items have no single price. */
export function plainPrice(ctx: CostContext, itemId: number): PlainPrice {
  const rows = ctx.rowsById.get(itemId);
  const row = plainRow(rows);
  return {
    row,
    price: row ? priceFromRow(row, ctx.priceBasis) : null,
    suffixOnly: Boolean(rows?.length) && row === undefined,
  };
}

/**
 * Yield of a recipe that makes an item. The parser guarantees a
 * positive yield whenever `productId` is set (null qty is valid only
 * on no-item recipes, which never reach the craft engine).
 */
function requireYield(recipe: Recipe): number {
  if (recipe.quantity === null) {
    throw new UmbralError(
      "upstream",
      `Recipe ${recipe.spell} (${recipe.name}) makes item ${String(recipe.productId)} but reports no yield.`,
    );
  }
  return recipe.quantity;
}

function recipeRef(recipe: Recipe): RecipeRef {
  return {
    recipeId: recipe.recipeId,
    spell: recipe.spell,
    name: recipe.name,
    profession: recipe.profession,
    yieldQuantity: requireYield(recipe),
  };
}

function unknownLine(itemId: number, quantity: number, reason: string): CostLine {
  return {
    itemId,
    quantity,
    source: "unknown",
    unitPriceCopper: null,
    costCopper: null,
    complete: false,
    reason,
  };
}

interface CraftLineParts {
  line: CostLine;
  recipe: Recipe;
}

function craftLineForRecipe(
  ctx: CostContext,
  recipe: Recipe,
  quantityNeeded: number,
  crafts: number,
  childProfession: string | null,
  depth: number,
  visited: ReadonlySet<number>,
): CraftLineParts {
  const childVisited = new Set(visited);
  if (recipe.productId !== null) childVisited.add(recipe.productId);
  const materials = recipe.reagents.map(([reagentId, reagentQty]) =>
    costForItemInternal(
      ctx,
      reagentId,
      reagentQty * crafts,
      childProfession,
      depth + 1,
      childVisited,
    ),
  );
  const complete = materials.every((child) => child.complete && child.costCopper !== null);
  const producedQuantity = crafts * requireYield(recipe);
  const line: CostLine = {
    itemId: recipe.productId as number,
    quantity: quantityNeeded,
    source: "craft",
    unitPriceCopper: null,
    costCopper: complete
      ? materials.reduce((sum, child) => sum + (child.costCopper as number), 0)
      : null,
    complete,
    crafts,
    producedQuantity,
    leftoverQuantity: producedQuantity - quantityNeeded,
    recipe: recipeRef(recipe),
    materials,
  };
  return { line, recipe };
}

function costForItemInternal(
  ctx: CostContext,
  itemId: number,
  quantity: number,
  professionConstraint: string | null,
  depth: number,
  visited: ReadonlySet<number>,
): CostLine {
  const visitedKey = [...visited].sort((a, b) => a - b).join(",");
  const cacheKey = `${itemId}|${quantity}|${professionConstraint ?? ""}|${depth}|${visitedKey}`;
  const cached = ctx.cache.get(cacheKey);
  if (cached) return cached;
  const finish = (line: CostLine): CostLine => {
    ctx.cache.set(cacheKey, line);
    return line;
  };

  const override = ctx.overrides.get(itemId);
  if (override !== undefined) {
    return finish({
      itemId,
      quantity,
      source: "override",
      unitPriceCopper: override,
      costCopper: override * quantity,
      complete: true,
    });
  }

  const completeOptions: Array<{ line: CostLine; priority: number }> = [];

  const vendor = ctx.vendorById.get(itemId);
  if (vendor) {
    completeOptions.push({
      priority: 0,
      line: {
        itemId,
        quantity,
        source: "vendor",
        unitPriceCopper: vendor.purchasePriceCopper / vendor.bundleSize,
        // Prorated per unit (an estimate when whole bundles cannot be
        // split); never presented as a realisable bundle checkout.
        costCopper: roundHalfUpDiv(vendor.purchasePriceCopper * quantity, vendor.bundleSize),
        complete: true,
        bundleSize: vendor.bundleSize,
        bundlePriceCopper: vendor.purchasePriceCopper,
        buyQuantity: Math.ceil(quantity / vendor.bundleSize) * vendor.bundleSize,
        checkoutCostCopper: Math.ceil(quantity / vendor.bundleSize) * vendor.purchasePriceCopper,
        estimatedProrated:
          quantity % vendor.bundleSize !== 0 ||
          vendor.purchasePriceCopper % vendor.bundleSize !== 0,
      },
    });
  }

  const plain = plainPrice(ctx, itemId);
  if (plain.row && plain.price !== null) {
    completeOptions.push({
      priority: 1,
      line: {
        itemId,
        quantity,
        source: "buy",
        unitPriceCopper: plain.price,
        costCopper: plain.price * quantity,
        complete: true,
        listedQuantity: plain.row.quantity,
      },
    });
  }

  // A back edge (this item is already an ancestor on the evaluation
  // path) forbids CRAFTING it again, but direct sources still apply:
  // an ancestor with an override, vendor or buy price is obtained
  // that way instead of becoming unknown.
  if (visited.has(itemId)) {
    if (completeOptions.length > 0) {
      completeOptions.sort((a, b) => {
        const byCost = (a.line.costCopper as number) - (b.line.costCopper as number);
        return byCost !== 0 ? byCost : a.priority - b.priority;
      });
      return finish((completeOptions[0] as { line: CostLine }).line);
    }
    return finish(unknownLine(itemId, quantity, "loop"));
  }

  let craftCandidates: CraftLineParts[] = [];
  if (ctx.intermediates !== "none" && depth <= MAX_CRAFT_DEPTH && !hasCooldownProduct(itemId)) {
    const recipes = ctx.recipesByProduct.get(itemId) ?? [];
    const allowed = recipes.filter(
      (recipe) =>
        !cooldownForSpell(recipe.spell) &&
        (ctx.intermediates === "any" ||
          professionConstraint === null ||
          recipe.profession === professionConstraint),
    );
    craftCandidates = allowed.map((recipe) => {
      const crafts = Math.ceil(quantity / requireYield(recipe));
      return craftLineForRecipe(
        ctx,
        recipe,
        quantity,
        crafts,
        ctx.intermediates === "same" ? recipe.profession : null,
        depth,
        visited,
      );
    });
    for (const candidate of craftCandidates) {
      if (candidate.line.complete) completeOptions.push({ priority: 2, line: candidate.line });
    }
  }

  if (completeOptions.length > 0) {
    completeOptions.sort((a, b) => {
      const byCost = (a.line.costCopper as number) - (b.line.costCopper as number);
      return byCost !== 0 ? byCost : a.priority - b.priority;
    });
    return finish((completeOptions[0] as { line: CostLine }).line);
  }
  if (craftCandidates.length > 0) {
    return finish((craftCandidates[0] as CraftLineParts).line);
  }

  let reason = "no_price";
  if (hasCooldownProduct(itemId)) reason = "cooldown_must_be_bought";
  else if (plain.suffixOnly) reason = "suffix_only_no_plain_row";
  else if (depth > MAX_CRAFT_DEPTH) reason = "max_depth_exceeded";
  return finish(unknownLine(itemId, quantity, reason));
}

export interface ItemCostOptions {
  /** Profession a craft source must belong to (`same` mode); null = any. */
  profession?: string | null;
  /** Ancestor items already on the evaluation path (loop detection); the planner seeds this. */
  visited?: ReadonlySet<number>;
}

/** Cheapest-source cost of obtaining `quantity` units of an item. */
export function costForItem(
  ctx: CostContext,
  itemId: number,
  quantity: number,
  options: ItemCostOptions = {},
): CostLine {
  return costForItemInternal(
    ctx,
    itemId,
    quantity,
    options.profession ?? null,
    1,
    options.visited ?? new Set(),
  );
}

export interface OneCraftCost {
  materials: CostLine[];
  complete: boolean;
  totalCopper: number | null;
}

/** Material cost of one craft of `recipe` (its yield), materials at their cheapest source. */
export function costOneCraft(ctx: CostContext, recipe: Recipe): OneCraftCost {
  const visited = new Set<number>();
  if (recipe.productId !== null) visited.add(recipe.productId);
  const materials = recipe.reagents.map(([reagentId, reagentQty]) =>
    costForItemInternal(
      ctx,
      reagentId,
      reagentQty,
      ctx.intermediates === "same" ? recipe.profession : null,
      1,
      visited,
    ),
  );
  const complete = materials.every((child) => child.complete && child.costCopper !== null);
  return {
    materials,
    complete,
    totalCopper: complete
      ? materials.reduce((sum, child) => sum + (child.costCopper as number), 0)
      : null,
  };
}

export interface CraftBreakdown {
  found: true;
  itemId: number;
  quantity: number;
  crafts: number;
  producedQuantity: number;
  leftoverQuantity: number;
  recipe: Recipe;
  materials: CostLine[];
  complete: boolean;
  totalCopper: number | null;
}

export type CraftBreakdownResult = CraftBreakdown | { found: false; itemId: number };

/**
 * Breakdown for crafting `quantity` units of a product: crafts round up
 * to whole yields, the cheapest complete recipe wins (deterministic
 * recipe order breaks ties and picks the shown incomplete breakdown).
 */
export function craftBreakdown(
  ctx: CostContext,
  productItemId: number,
  quantity: number,
): CraftBreakdownResult {
  const recipes = ctx.recipesByProduct.get(productItemId) ?? [];
  if (recipes.length === 0) return { found: false, itemId: productItemId };
  const candidates = recipes.map((recipe) => {
    const crafts = Math.ceil(quantity / requireYield(recipe));
    return craftLineForRecipe(
      ctx,
      recipe,
      quantity,
      crafts,
      ctx.intermediates === "same" ? recipe.profession : null,
      0,
      new Set(),
    );
  });
  const completeCandidates = candidates.filter((candidate) => candidate.line.complete);
  const pool = completeCandidates.length > 0 ? completeCandidates : candidates;
  pool.sort((a, b) => {
    if (completeCandidates.length > 0) {
      const byCost = (a.line.costCopper as number) - (b.line.costCopper as number);
      if (byCost !== 0) return byCost;
      return compareRecipes(a.recipe, b.recipe);
    }
    return compareRecipes(a.recipe, b.recipe);
  });
  const chosen = pool[0] as CraftLineParts;
  return {
    found: true,
    itemId: productItemId,
    quantity,
    crafts: chosen.line.crafts as number,
    producedQuantity: chosen.line.producedQuantity as number,
    leftoverQuantity: chosen.line.leftoverQuantity as number,
    recipe: chosen.recipe,
    materials: chosen.line.materials as CostLine[],
    complete: chosen.line.complete,
    totalCopper: chosen.line.costCopper,
  };
}

/** Leaf (non-craft) lines under a cost line, depth-first. */
export function flattenLeaves(line: CostLine): CostLine[] {
  if (line.source === "craft" && line.materials) {
    return line.materials.flatMap((child) => flattenLeaves(child));
  }
  return [line];
}

/** Sum of line costs, or null when any line is incomplete (never a partial sum as a total). */
export function sumKnownCost(lines: readonly CostLine[]): number | null {
  let total = 0;
  for (const line of lines) {
    if (!line.complete || line.costCopper === null) return null;
    total += line.costCopper;
  }
  return total;
}
