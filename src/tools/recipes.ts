import { z } from "zod";

import { cooldownForSpell } from "../data/cooldowns.ts";
import { VENDOR_ENTRIES } from "../data/vendor.ts";
import { UmbralError } from "../errors.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import { parseSearchResponse } from "../parse.ts";
import { resolveSearchItemName } from "../resolve.ts";
import type { Recipe } from "../types.ts";
import { ToolCancelledError, type ToolDef, type ToolJsonSchema } from "./register.ts";
import { assertSearchableQuery } from "./search.ts";
import {
  metaFor,
  nowOf,
  optStringArg,
  parseItemRef,
  parseToolArgs,
  resolveMarketArg,
  type ToolDeps,
} from "./shared.ts";

const schema = z.object({
  profession: z.string().optional(),
  product: z.union([z.number(), z.string()]).optional(),
  reagent: z.union([z.number(), z.string()]).optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

export const PROFESSIONS = [
  "alchemy",
  "blacksmithing",
  "cooking",
  "enchanting",
  "engineering",
  "first-aid",
  "fishing",
  "herbalism",
  "leatherworking",
  "mining",
  "skinning",
  "tailoring",
] as const;

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    profession: { type: "string", enum: [...PROFESSIONS] },
    product: {
      type: ["string", "number"],
      description: "Item id or exact item name this recipe makes",
    },
    reagent: {
      type: ["string", "number"],
      description: "Material item id or exact item name",
    },
    limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 20" },
    offset: { type: "integer", minimum: 0 },
  },
};

/** Fixed deterministic recipe order: profession, name, recipe id (nulls last), spell. */
function compareRecipes(a: Recipe, b: Recipe): number {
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

/**
 * Resolves a product/reagent argument (id or exact case-insensitive
 * name) exactly as `umbral_item` resolves its item argument: ids need
 * no lookup; names go through one global search, where one exact match
 * wins, several exact ids or partial-only matches fail
 * `ambiguous_item` with candidates, and no match fails `not_found`
 * suggesting `umbral_search`. A name is never guessed. Recipes are
 * global, so no market is required.
 */
async function resolveRecipeItemArg(
  deps: ToolDeps,
  value: unknown,
  argument: string,
): Promise<number> {
  let ref: ReturnType<typeof parseItemRef>;
  try {
    ref = parseItemRef(value);
  } catch {
    throw new UmbralError(
      "validation",
      `${argument} must be a positive integer item id or a non-empty exact item name; got ${JSON.stringify(value)}.`,
    );
  }
  if (ref.kind === "id") return ref.id;
  assertSearchableQuery(ref.name, `${argument} name`);
  const raw = await deps.client.getJson("/api/forever/v1/search", { q: ref.name, limit: 50 });
  return resolveSearchItemName(ref.name, parseSearchResponse(raw).items);
}

/** Time budget for the optional recipe-row name lookup. */
export const NAME_LOOKUP_BUDGET_MS = 3_000;
/** After a failed/expired name lookup, new lookups wait this long. */
export const NAME_LOOKUP_FAILURE_SKIP_MS = 30_000;

const nameLookupSkipUntilMs = new WeakMap<object, number>();
const NAME_LOOKUP_TIMED_OUT = Symbol("name-lookup-timed-out");

/**
 * Best-effort item names for recipe rows: when a market is
 * configured, the configured house's (cached) listings plus vendor
 * names. The lookup is raced against a 3 s budget: recipes are
 * already in hand, so a hanging `/items` must not hold the call.
 * On expiry the shared fetch keeps running (its result still lands
 * in the store cache, so the next call joins it or hits the cache
 * and gets the names — expiry alone sets no skip). New lookups are
 * skipped for 30 s only after a failed lookup. Unconfigured markets
 * and fetch failures likewise yield `undefined`; cancellation
 * still propagates.
 */
async function bestEffortNameById(
  deps: ToolDeps,
  signal?: AbortSignal,
): Promise<Map<number, string> | undefined> {
  if (signal?.aborted) throw new ToolCancelledError();
  const skipUntil = nameLookupSkipUntilMs.get(deps.store) ?? 0;
  if (nowOf(deps) < skipUntil) return undefined;

  const lookup = (async (): Promise<Map<number, string>> => {
    const market = await resolveMarketArg(deps, {});
    const view = await deps.store.getHouseItems(market);
    const names = new Map<number, string>();
    for (const row of view.items.rows) {
      if (!names.has(row.id)) names.set(row.id, row.name);
    }
    for (const entry of VENDOR_ENTRIES) {
      if (!names.has(entry.itemId)) names.set(entry.itemId, entry.name);
    }
    return names;
  })();
  // On budget expiry the lookup continues in the background; a late
  // rejection must not surface as an unhandled rejection.
  lookup.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const budget = new Promise<typeof NAME_LOOKUP_TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(NAME_LOOKUP_TIMED_OUT), NAME_LOOKUP_BUDGET_MS);
  });
  const racers: Array<Promise<unknown>> = [lookup, budget];
  if (signal) {
    racers.push(
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new ToolCancelledError());
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    );
  }
  try {
    const result = await Promise.race(racers);
    if (signal?.aborted) throw new ToolCancelledError();
    if (result === NAME_LOOKUP_TIMED_OUT) {
      // No skip on expiry: the in-flight fetch is shared, so later
      // calls join it or hit the cache instead of re-requesting.
      return undefined;
    }
    return result as Map<number, string>;
  } catch (err) {
    if (signal?.aborted || err instanceof ToolCancelledError) throw new ToolCancelledError();
    nameLookupSkipUntilMs.set(deps.store, nowOf(deps) + NAME_LOOKUP_FAILURE_SKIP_MS);
    return undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function handler(
  deps: ToolDeps,
  rawArgs: unknown,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const professionRaw = optStringArg(args.profession, "profession");
  let profession: string | undefined;
  if (professionRaw !== undefined) {
    profession = professionRaw.trim().toLowerCase();
    if (!(PROFESSIONS as readonly string[]).includes(profession)) {
      throw new UmbralError(
        "validation",
        `profession must be one of ${PROFESSIONS.join(", ")}; got ${JSON.stringify(professionRaw)}.`,
      );
    }
  }
  const productId =
    args.product === undefined
      ? undefined
      : await resolveRecipeItemArg(deps, args.product, "product");
  const reagentId =
    args.reagent === undefined
      ? undefined
      : await resolveRecipeItemArg(deps, args.reagent, "reagent");

  const view = await deps.store.getRecipes();
  const filtered = view.recipes.recipes.filter((recipe) => {
    if (profession !== undefined && recipe.profession !== profession) return false;
    if (productId !== undefined && recipe.productId !== productId) return false;
    if (
      reagentId !== undefined &&
      !recipe.reagents.some(([reagentItemId]) => reagentItemId === reagentId)
    ) {
      return false;
    }
    return true;
  });
  filtered.sort(compareRecipes);
  const nameById = filtered.length === 0 ? undefined : await bestEffortNameById(deps, signal);
  const nameOf = (itemId: number): string | null => nameById?.get(itemId) ?? null;

  const rows = filtered.map((recipe) => {
    const cooldown = cooldownForSpell(recipe.spell);
    return {
      recipe_id: recipe.recipeId,
      spell: recipe.spell,
      name: recipe.name,
      profession: recipe.profession,
      // Cooldown recipes carry their cooldown fields (minutes and
      // hours, plus the shared group when there is one).
      ...(cooldown
        ? {
            cooldown_minutes: cooldown.cooldownMinutes,
            cooldown_hours: Math.round((cooldown.cooldownMinutes / 60) * 100) / 100,
            cooldown_group: cooldown.group,
          }
        : {}),
      product:
        recipe.productId !== null
          ? { id: recipe.productId, url: itemUrl(recipe.productId), name: nameOf(recipe.productId) }
          : null,
      product_quantity: recipe.quantity,
      materials: recipe.reagents.map(([itemId, quantity]) => ({
        id: itemId,
        url: itemUrl(itemId),
        name: nameOf(itemId),
        quantity,
      })),
      taught_by: recipe.taughtBy.map((itemId) => ({
        id: itemId,
        url: itemUrl(itemId),
        name: nameOf(itemId),
      })),
      skill: recipe.skill,
      yellow: recipe.yellow,
      grey: recipe.grey,
    };
  });

  return buildPagedResult(rows, {
    limit: args.limit,
    offset: args.offset,
    make: (pageRows, page) => ({
      ...metaFor(deps, { omitStaleWhenUnpublished: true }),
      market: "global",
      ...(productId !== undefined ? { product_id: productId } : {}),
      ...(reagentId !== undefined ? { reagent_id: reagentId } : {}),
      rows: pageRows,
      page,
    }),
  });
}

export const recipesTool: ToolDef<typeof schema> = {
  name: "umbral_recipes",
  description:
    "List profession recipes — product, yield, materials, skill levels and the items that teach them — for the whole game (no market required; product/materials/taught_by carry a name when a market is configured, else null). Arguments: profession, product (item id or exact name it makes; the resolved id is reported as product_id), reagent (material item id or exact name; reported as reagent_id), limit/offset.",
  schema,
  jsonSchema,
  handler,
};
