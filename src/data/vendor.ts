// Curated vendor-sold crafting materials (design decision 8).
//
// A Blizzard `purchase_price` alone NEVER makes an item vendor-sold:
// Blizzard reports a purchase price for every item (Thorium Bar 12359
// has 2400 and is not sold by any vendor). An item is listed here only
// when all three checks held on the source date:
//   1. Umbral Market's item-source information ("Common Vendor Items",
//      https://umbralmarket.com/forever/armory-mcp) lists it as a vendor
//      item — the control case Thorium Bar resolves there to
//      crafted-only and is excluded;
//   2. the item is actually used as a reagent by the live /recipes list;
//   3. Blizzard static Forever data (`static-forever-eu`) matches the
//      id, English name, purchase_price and purchase_quantity below.
// `scripts/verify-curated.ts` re-checks (2) and (3); it is a maintainer
// script and is not shipped. The user spot-checks vendor prices in game.
//
// Prices are BASE vendor prices (purchase_price per purchase_quantity
// bundle); actual vendors vary by about 10%. The engine prices vendor
// material prorated per unit and labels that estimate; it never claims
// a bundle can be split at checkout.

export type VendorConfidence = "high" | "medium";

export interface VendorEntry {
  itemId: number;
  name: string;
  /** Blizzard purchase_price: copper for one whole bundle. */
  purchasePriceCopper: number;
  /** Blizzard purchase_quantity: units in one vendor bundle (1-200 here; Razor Arrow is 200). */
  bundleSize: number;
  /** Where vendor-sold status and price were sourced (URL). */
  source: string;
  /** ISO date (YYYY-MM-DD) the entry was sourced/checked. */
  sourceDate: string;
  confidence: VendorConfidence;
  /** In-game confirmation note (Honored, Ironforge) when spot-checked in game. */
  inGameConfirmed?: string;
}

const ARMORY = "https://umbralmarket.com/forever/armory-mcp";
const CHECKED = "2026-12-29";

function entry(
  itemId: number,
  name: string,
  purchasePriceCopper: number,
  bundleSize: number,
  confidence: VendorConfidence,
  source: string = ARMORY,
  inGameConfirmed?: string,
): VendorEntry {
  const record: VendorEntry = {
    itemId,
    name,
    purchasePriceCopper,
    bundleSize,
    source,
    sourceDate: CHECKED,
    confidence,
  };
  if (inGameConfirmed !== undefined) record.inGameConfirmed = inGameConfirmed;
  return record;
}

const IRONFORGE_CONFIRMED = "In-game confirmed 2026-12-29 (Honored, Ironforge): ";

export const VENDOR_ENTRIES: readonly VendorEntry[] = [
  // Vials.
  entry(3371, "Empty Vial", 20, 5, "high"),
  entry(
    8925,
    "Crystal Vial",
    2500,
    5,
    "high",
    "https://www.wowhead.com/forever/item=8925",
    `${IRONFORGE_CONFIRMED}2250c/5`,
  ),
  entry(3372, "Leaded Vial", 200, 5, "high"),
  entry(18256, "Imbued Vial", 30000, 5, "high"),
  // Threads.
  entry(
    2320,
    "Coarse Thread",
    10,
    1,
    "high",
    "https://gamemargins.com/wow-forever/item/2320-coarse-thread",
    `${IRONFORGE_CONFIRMED}9c/1`,
  ),
  entry(2321, "Fine Thread", 100, 1, "high"),
  entry(4291, "Silken Thread", 500, 1, "medium"),
  entry(8343, "Heavy Silken Thread", 2000, 1, "medium"),
  entry(14341, "Rune Thread", 5000, 1, "medium", ARMORY, `${IRONFORGE_CONFIRMED}4500c/1`),
  // Salt and coal.
  entry(4289, "Salt", 50, 1, "medium"),
  entry(3857, "Coal", 500, 1, "medium"),
  // Spices.
  entry(2678, "Mild Spices", 10, 5, "medium"),
  entry(2692, "Hot Spices", 40, 1, "medium"),
  entry(3713, "Soothing Spices", 160, 1, "medium"),
  // Dyes.
  entry(2604, "Red Dye", 50, 1, "medium"),
  entry(6260, "Blue Dye", 50, 1, "medium"),
  entry(2605, "Green Dye", 100, 1, "medium"),
  entry(4342, "Purple Dye", 2500, 1, "medium"),
  entry(4341, "Yellow Dye", 500, 1, "medium"),
  entry(6261, "Orange Dye", 1000, 1, "medium"),
  entry(10290, "Pink Dye", 2500, 1, "medium"),
  entry(4340, "Gray Dye", 350, 1, "medium"),
  entry(2325, "Black Dye", 1000, 1, "medium"),
  // Flux, wood and bleach.
  entry(2880, "Weak Flux", 100, 1, "high"),
  entry(3466, "Strong Flux", 2000, 1, "high"),
  entry(18567, "Elemental Flux", 150000, 1, "high", ARMORY, `${IRONFORGE_CONFIRMED}135000c/1`),
  entry(4470, "Simple Wood", 38, 1, "high"),
  entry(11291, "Star Wood", 4500, 1, "high"),
  entry(2324, "Bleach", 25, 1, "high"),
  // Water, milk, stocks and drinks.
  entry(159, "Refreshing Spring Water", 25, 5, "high"),
  entry(1179, "Ice Cold Milk", 125, 5, "high"),
  entry(4400, "Heavy Stock", 2000, 1, "high"),
  entry(4399, "Wooden Stock", 200, 1, "high"),
  entry(1205, "Melon Juice", 500, 5, "high"),
  entry(1645, "Moonberry Juice", 2000, 5, "high"),
  entry(1708, "Sweet Nectar", 1000, 5, "high"),
  entry(2594, "Flagon of Dwarven Honeymead", 1500, 1, "high"),
  entry(2596, "Skin of Dwarven Stout", 120, 1, "high"),
  entry(2723, "Bottle of Dalaran Noir", 50, 1, "high"),
  // Sundries used as reagents.
  entry(3030, "Razor Arrow", 300, 200, "high"),
  entry(4536, "Shiny Red Apple", 25, 5, "high"),
  entry(4605, "Red-speckled Mushroom", 125, 5, "high"),
  entry(6217, "Copper Rod", 124, 1, "high"),
  entry(6530, "Nightcrawlers", 100, 1, "high"),
  entry(8766, "Morning Glory Dew", 4000, 5, "high"),
  entry(10284, "Simple Flour", 200, 1, "high", ARMORY, `${IRONFORGE_CONFIRMED}180c/1`),
  entry(
    272941,
    "Thick Logs",
    200000,
    1,
    "high",
    ARMORY,
    `${IRONFORGE_CONFIRMED}180000c/1 (unlimited)`,
  ),
];

export const VENDOR_BY_ITEM_ID: ReadonlyMap<number, VendorEntry> = new Map(
  VENDOR_ENTRIES.map((entry) => [entry.itemId, entry]),
);

/** Base vendor price per unit (bundle price / bundle size; may be fractional in general). */
export function vendorUnitPriceCopper(entry: VendorEntry): number {
  return entry.purchasePriceCopper / entry.bundleSize;
}
