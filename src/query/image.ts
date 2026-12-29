// SQLite image builder for the query tool: builds an in-memory
// database from the current snapshots and serializes it to bytes the
// child process loads read-only (nothing is ever written to disk).
// Images are cached per snapshot store, keyed by the snapshots'
// publish/fetch stamps, so repeat queries reuse the built image.

import { Database } from "bun:sqlite";

import { COOLDOWN_ENTRIES } from "../data/cooldowns.ts";
import { VENDOR_ENTRIES } from "../data/vendor.ts";
import { itemUrl } from "../format.ts";
import type {
  HouseHistoryView,
  HouseItemsView,
  HousesSnapshot,
  RecipesView,
  SnapshotStore,
} from "../store.ts";
import { TABLES } from "./schema-data.ts";

export interface ImageInput {
  itemsView: HouseItemsView;
  historyView: HouseHistoryView;
  recipesView: RecipesView;
  houses: HousesSnapshot;
}

function createTables(db: Database): void {
  for (const table of TABLES) {
    // Identifiers are quoted: `set` (houses) is a SQLite keyword in
    // some positions and would otherwise be a syntax error.
    const columns = table.columns.map((column) => `"${column.name}" ${column.type}`).join(", ");
    db.exec(`CREATE TABLE "${table.name}" (${columns})`);
  }
}

function insertRows(
  db: Database,
  table: string,
  rows: readonly (readonly (string | number | null)[])[],
): void {
  if (rows.length === 0) return;
  const columns = TABLES.find((def) => def.name === table)?.columns ?? [];
  const placeholders = columns.map(() => "?").join(", ");
  const insert = db.query(`INSERT INTO ${table} VALUES (${placeholders})`);
  const runAll = db.transaction(() => {
    for (const row of rows) insert.run(...row);
  });
  runAll();
}

export function buildImage(input: ImageInput): Uint8Array {
  const db = new Database(":memory:");
  try {
    createTables(db);

    insertRows(
      db,
      "listings",
      input.itemsView.items.rows.map((row) => [
        row.id,
        row.bkey,
        row.sfx,
        row.name,
        row.quality,
        row.itemClass,
        row.itemSubclass,
        row.itemLevel,
        row.requiredLevel,
        row.minPriceCopper,
        row.marketValueCopper,
        row.medianCopper,
        row.quantity,
        row.auctions,
        row.change24Percent ?? null,
        row.soldPerDay ?? null,
        row.saleRate ?? null,
        row.avgSaleCopper ?? null,
        itemUrl(row.id),
      ]),
    );

    const historyRows: Array<Array<string | number | null>> = [];
    for (const [itemId, dayValues] of input.historyView.history.byItemId) {
      const days = input.historyView.history.days;
      dayValues.forEach((dayValue, index) => {
        if (dayValue === null) return;
        const dayTs = days[index] as number;
        historyRows.push([
          itemId,
          dayTs,
          new Date(dayTs * 1000).toISOString().slice(0, 10),
          dayValue.minPriceCopper,
          // History averages arrive fractional; store integer copper
          // rounded like the other tools' money values.
          dayValue.marketValueCopper === null ? null : Math.round(dayValue.marketValueCopper),
          dayValue.medianCopper === null ? null : Math.round(dayValue.medianCopper),
          dayValue.quantity,
        ]);
      });
    }
    insertRows(db, "history", historyRows);

    insertRows(
      db,
      "recipes",
      input.recipesView.recipes.recipes.map((recipe) => [
        recipe.recipeId,
        recipe.spell,
        recipe.name,
        recipe.profession,
        recipe.productId,
        recipe.quantity,
        recipe.skill,
        recipe.yellow,
        recipe.grey,
        JSON.stringify(recipe.taughtBy),
      ]),
    );
    insertRows(
      db,
      "recipe_materials",
      input.recipesView.recipes.recipes.flatMap((recipe) =>
        recipe.reagents.map(([itemId, quantity]) => [recipe.spell, itemId, quantity]),
      ),
    );

    insertRows(
      db,
      "vendor_prices",
      VENDOR_ENTRIES.map((entry) => [
        entry.itemId,
        entry.name,
        entry.purchasePriceCopper,
        entry.bundleSize,
        entry.purchasePriceCopper / entry.bundleSize,
      ]),
    );

    insertRows(
      db,
      "cooldowns",
      COOLDOWN_ENTRIES.map((entry) => [
        entry.spellId,
        entry.recipeName,
        entry.productItemId,
        entry.profession,
        entry.cooldownMinutes,
        Math.round((entry.cooldownMinutes / 60) * 100) / 100,
        entry.group,
        entry.source,
        entry.sourceDate,
      ]),
    );

    const houseRows: Array<Array<string | number | null>> = [];
    for (const set of input.houses.data.sets) {
      for (const faction of ["alliance", "horde", "neutral"] as const) {
        houseRows.push([
          input.houses.region,
          set.set,
          set.label,
          set.ruleset,
          faction,
          set.houses[faction],
          set.listings?.[faction] ?? null,
          set.nItems?.[faction] ?? null,
          set.empty ? 1 : 0,
          set.updatedUnixSec ?? input.houses.data.updatedUnixSec,
        ]);
      }
    }
    insertRows(db, "houses", houseRows);

    db.exec("CREATE INDEX idx_listings_id ON listings (id)");
    db.exec("CREATE INDEX idx_history_item_day ON history (item_id, day_ts)");
    db.exec("CREATE INDEX idx_recipes_product ON recipes (product_id)");
    db.exec("CREATE INDEX idx_recipe_materials_spell ON recipe_materials (spell)");
    db.exec("CREATE INDEX idx_recipe_materials_item ON recipe_materials (item_id)");

    return new Uint8Array(db.serialize());
  } finally {
    db.close();
  }
}

interface CachedImage {
  key: string;
  image: Uint8Array;
}

const imageCache = new WeakMap<SnapshotStore, CachedImage>();

/** Returns the cached image for this store when the snapshot key is unchanged. */
export function getOrBuildImage(
  store: SnapshotStore,
  key: string,
  build: () => Uint8Array,
): Uint8Array {
  const cached = imageCache.get(store);
  if (cached && cached.key === key) return cached.image;
  const image = build();
  imageCache.set(store, { key, image });
  return image;
}
