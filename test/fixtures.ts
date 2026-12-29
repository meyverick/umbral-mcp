// Synthetic fixtures shaped after the documented Umbral responses.
// No live captures: the terms forbid republishing upstream data, and
// these builders keep every test offline and deterministic.

export const ITEM_FIELDS = [
  "id",
  "bkey",
  "sfx",
  "name",
  "q",
  "icon",
  "cls",
  "sub",
  "ilvl",
  "req",
  "minp",
  "mkt",
  "med",
  "qty",
  "n",
  "chg24",
  "inv",
  "sold_per_day",
  "sale_rate",
  "avg_sale",
] as const;

export function itemRow(partial: Record<string, unknown> = {}): unknown[] {
  const base: Record<string, unknown> = {
    id: 12360,
    bkey: "",
    sfx: "",
    name: "Arcanite Bar",
    q: 3,
    icon: "inv_ingot_08",
    cls: 7,
    sub: 10,
    ilvl: 50,
    req: 50,
    minp: 400000,
    mkt: 420000,
    med: 410000,
    qty: 12,
    n: 3,
    chg24: 1.5,
    inv: "Bag",
    sold_per_day: 2.5,
    sale_rate: 0.4,
    avg_sale: 415000,
  };
  const merged = { ...base, ...partial };
  return ITEM_FIELDS.map((field) => merged[field]);
}

export function housesPayload(
  updatedUnixSec = 1_700_000_000,
  setUpdatedUnixSec?: number,
): Record<string, unknown> {
  const perSetUpdated = setUpdatedUnixSec ?? updatedUnixSec;
  const setEntry = (
    set: string,
    ruleset: string | null,
    label: string,
    empty: boolean,
    alliance: number,
    horde: number,
    neutral: number,
  ) => ({
    set,
    ruleset,
    label,
    confirmed: false,
    empty,
    houses: { alliance, horde, neutral },
    listings: { alliance: 100, horde: 90, neutral: 10 },
    n_items: { alliance: 50, horde: 45, neutral: 5 },
    updated: perSetUpdated,
    scanned: {
      alliance: perSetUpdated + 60,
      horde: perSetUpdated + 61,
      neutral: perSetUpdated + 62,
    },
  });
  return {
    region: "eu",
    default_set: "B",
    confirmed: false,
    sets: [
      setEntry("A", "pvp", "PvP", false, 1, 2, 3),
      setEntry("B", "normal", "PvE", false, 11, 12, 13),
      setEntry("C", null, "Reserved", true, 21, 22, 23),
      setEntry("D", "rp", "Roleplay", false, 31, 32, 33),
      setEntry("E", "rppvp", "Roleplay PvP", false, 41, 42, 43),
    ],
    updated: updatedUnixSec,
    scanned: updatedUnixSec + 60,
    credit: "Data by Umbral Market",
    home: "https://umbralmarket.com/forever",
  };
}

export function itemsPayload(
  rows: unknown[][] = [itemRow()],
  tsUnixSec?: number,
): Record<string, unknown> {
  // Live shape (probed 2026-12-29): publish time is top-level `ts`
  // (plus `scanned`); there is no `updated` field on /items.
  const ts = tsUnixSec ?? 1_700_000_000;
  return {
    fields: [...ITEM_FIELDS],
    rows,
    ts,
    scanned: ts + 60,
    credit: "Data by Umbral Market",
    home: "https://umbralmarket.com/forever",
    item_url: "https://umbralmarket.com/forever/item/{id}",
  };
}

export function houseHistoryPayload(tsUnixSec?: number): Record<string, unknown> {
  // Live shape: top-level `ts`/`scanned` publish times, no `updated`.
  const ts = tsUnixSec ?? 1_700_006_400;
  return {
    region: "eu",
    house: 11,
    days: [1_699_920_000, 1_700_006_400],
    fields: ["minp", "mkt", "med", "qty"],
    items: {
      "12360": [[400000, 420000.5, 410000, 12], null],
      "12809": [
        [1200, 1300, 1250, 40],
        [1100, 1250.25, 1200, 38],
      ],
    },
    ts,
    scanned: ts + 60,
    credit: "Data by Umbral Market",
  };
}

export function recipesPayload(): Record<string, unknown> {
  return {
    professions: { alchemy: "Alchemy", blacksmithing: "Blacksmithing", enchanting: "Enchanting" },
    recipes: [
      {
        recipe: 54827,
        spell: 19521,
        name: "Thorium Poleaxe",
        profession: "blacksmithing",
        product: 250615,
        qty: 1,
        reagents: [
          [12360, 4],
          [12809, 2],
        ],
        taught_by: [4499],
        skill: 260,
        yellow: 275,
        grey: 295,
      },
      {
        recipe: null,
        spell: 100,
        name: "Major Healing Potion",
        profession: "alchemy",
        product: null,
        qty: null,
        reagents: [[118, 1]],
        taught_by: [],
        skill: null,
        yellow: 50,
        grey: 80,
      },
      {
        // Enchant: makes no item, so live `qty` is null alongside product.
        recipe: 55002,
        spell: 20001,
        name: "Enchant Chest - Minor Health",
        profession: "enchanting",
        product: null,
        qty: null,
        reagents: [[10940, 1]],
        taught_by: [],
        skill: 1,
        yellow: 45,
        grey: 65,
      },
    ],
    credit: "Data by Umbral Market",
  };
}
