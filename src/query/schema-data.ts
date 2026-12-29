// Table and column definitions for the SQL query tool (task 6.3).
// This single source of truth drives both the SQLite image builder
// (CREATE TABLE statements) and the umbral_schema tool output, so the
// documented columns always match the built tables. Money columns end
// in `_copper` and are integer copper unless noted as averages.

export interface ColumnDef {
  name: string;
  type: "INTEGER" | "TEXT" | "REAL";
  unit?: string;
  description: string;
}

export interface TableDef {
  name: string;
  description: string;
  columns: readonly ColumnDef[];
}

const col = (
  name: string,
  type: ColumnDef["type"],
  description: string,
  unit?: string,
): ColumnDef => ({
  name,
  type,
  description,
  ...(unit !== undefined ? { unit } : {}),
});

export const TABLES: readonly TableDef[] = [
  {
    name: "listings",
    description:
      "Current listings for the chosen house, one row per variant (plain item has bkey '').",
    columns: [
      col("id", "INTEGER", "Item id"),
      col("bkey", "TEXT", "Variant key; empty string is the plain item"),
      col("sfx", "TEXT", "Variant suffix text"),
      col("name", "TEXT", "Item name"),
      col("quality", "INTEGER", "Quality 0-7"),
      col("item_class", "INTEGER", "Item class id"),
      col("item_subclass", "INTEGER", "Item subclass id"),
      col("item_level", "INTEGER", "Item level"),
      col("required_level", "INTEGER", "Required level"),
      col("min_price_copper", "INTEGER", "Lowest buyout per unit, or null when unlisted", "copper"),
      col(
        "market_value_copper",
        "INTEGER",
        "Market value (cheapest 15% of units), or null",
        "copper",
      ),
      col("median_copper", "INTEGER", "Median price, or null", "copper"),
      col("quantity", "INTEGER", "Listed units"),
      col("auctions", "INTEGER", "Auctions for this row"),
      col("change_24_percent", "REAL", "24-hour price change", "percent"),
      col("sold_per_day", "REAL", "TSM sales per day (region-wide estimate)", "units/day"),
      col("sale_rate", "REAL", "TSM sale rate"),
      col("avg_sale_copper", "INTEGER", "TSM average sale price, or null", "copper"),
      col("url", "TEXT", "Umbral Market item page URL"),
    ],
  },
  {
    name: "history",
    description:
      "Daily price history for the chosen house, one row per item per listed day (no variants).",
    columns: [
      col("item_id", "INTEGER", "Item id"),
      col("day_ts", "INTEGER", "Day start, unix seconds (00:00 UTC)", "unix seconds"),
      col("date", "TEXT", "Day, YYYY-MM-DD UTC"),
      col("min_price_copper", "INTEGER", "Lowest price that day, or null", "copper"),
      col(
        "market_value_copper",
        "INTEGER",
        "Daily market value, integer copper rounded from the daily average, or null",
        "copper",
      ),
      col(
        "median_copper",
        "INTEGER",
        "Daily median, integer copper rounded from the daily average, or null",
        "copper",
      ),
      col("quantity", "REAL", "Daily listed quantity average, or null"),
    ],
  },
  {
    name: "recipes",
    description: "All profession recipes (global, not house-scoped).",
    columns: [
      col("recipe_id", "INTEGER", "Blizzard recipe id, or null"),
      col("spell", "INTEGER", "Recipe spell id"),
      col("name", "TEXT", "Recipe name"),
      col("profession", "TEXT", "Profession key, e.g. alchemy"),
      col("product_id", "INTEGER", "Item id it makes, or null for enchants and similar"),
      col(
        "product_quantity",
        "INTEGER",
        "Units produced per craft, or null when product_id is null",
      ),
      col("skill", "INTEGER", "Skill needed, or null"),
      col("yellow", "INTEGER", "Skill level where the recipe turns yellow, or null"),
      col("grey", "INTEGER", "Skill level where the recipe turns grey, or null"),
      col("taught_by", "TEXT", "JSON array of item ids that teach the recipe ([] = trainer)"),
    ],
  },
  {
    name: "recipe_materials",
    description: "Materials of each recipe, joined to recipes on spell.",
    columns: [
      col("spell", "INTEGER", "Recipe spell id (join to recipes.spell)"),
      col("item_id", "INTEGER", "Material item id"),
      col("quantity", "INTEGER", "Units needed per craft"),
    ],
  },
  {
    name: "vendor_prices",
    description:
      "Curated vendor-sold crafting materials at base vendor prices (actual vendors vary about 10%, reputation discounts are not applied).",
    columns: [
      col("item_id", "INTEGER", "Item id"),
      col("name", "TEXT", "Item name"),
      col("bundle_price_copper", "INTEGER", "Vendor price for one whole bundle", "copper"),
      col("bundle_size", "INTEGER", "Units in one vendor bundle"),
      col(
        "unit_price_copper",
        "REAL",
        "Base price per unit (bundle_price_copper / bundle_size)",
        "copper",
      ),
    ],
  },
  {
    name: "cooldowns",
    description:
      "Crafting cooldowns by recipe spell (shared-transmute group members share one timer).",
    columns: [
      col("spell_id", "INTEGER", "Recipe spell id (join to recipes.spell)"),
      col("recipe_name", "TEXT", "Recipe name"),
      col("product_item_id", "INTEGER", "Item id the recipe makes"),
      col("profession", "TEXT", "Profession key"),
      col("cooldown_minutes", "INTEGER", "Cooldown duration", "minutes"),
      col("cooldown_hours", "REAL", "Cooldown duration", "hours"),
      col("cooldown_group", "TEXT", "Shared cooldown group id, or null for an individual timer"),
      col("source", "TEXT", "Source URL for the curated entry"),
      col("source_date", "TEXT", "Date the source was checked (YYYY-MM-DD)"),
    ],
  },
  {
    name: "houses",
    description:
      "Auction houses of the region, one row per faction per realm type (rows with house_id null are reserved/empty).",
    columns: [
      col("region", "TEXT", "Region (eu/us)"),
      col("set", "TEXT", "Set letter"),
      col("label", "TEXT", "Realm type label"),
      col("realm", "TEXT", "Realm slug (normal/pvp/rp/rppvp), or null for the reserved set"),
      col("faction", "TEXT", "alliance, horde or neutral (Blackwater)"),
      col("house_id", "INTEGER", "House id, or null when the set has none for this faction"),
      col("listings", "INTEGER", "Auctions in the last scan, or null"),
      col("n_items", "INTEGER", "Distinct items in the last scan, or null"),
      col("empty", "INTEGER", "1 when the realm type is empty, else 0"),
      col(
        "published_at_unix",
        "INTEGER",
        "Publish time of this set, unix seconds, or null",
        "unix seconds",
      ),
    ],
  },
];

export const QUERY_LIMITS = {
  maxRows: 200,
  maxChars: 60_000,
  timeoutMs: 5_000,
  maxConcurrent: 2,
  maxMemoryBytes: 512 * 1024 * 1024,
} as const;

export const EXAMPLE_QUERIES: readonly string[] = [
  "SELECT id, name, min_price_copper FROM listings WHERE market_value_copper > 100000 ORDER BY market_value_copper DESC LIMIT 5",
  "SELECT r.name AS recipe, m.item_id, m.quantity FROM recipes r JOIN recipe_materials m ON m.spell = r.spell LIMIT 10",
  "SELECT profession, COUNT(*) AS recipes FROM recipes GROUP BY profession ORDER BY recipes DESC LIMIT 10",
  "SELECT item_id, COUNT(*) AS days_listed FROM history GROUP BY item_id ORDER BY days_listed DESC LIMIT 5",
  "SELECT name, bundle_price_copper, bundle_size FROM vendor_prices ORDER BY bundle_price_copper DESC LIMIT 5",
  "SELECT recipe_name, cooldown_minutes FROM cooldowns ORDER BY cooldown_minutes DESC LIMIT 5",
];
