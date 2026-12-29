import { FakeUpstream } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

export function recipeRow(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    recipe: null,
    spell: 101,
    name: "Recipe",
    profession: "alchemy",
    product: 7001,
    qty: 1,
    reagents: [],
    taught_by: [],
    skill: null,
    yellow: null,
    grey: null,
    ...partial,
  };
}

export function historyPayload(listedByItem: Record<number, number>): Record<string, unknown> {
  const start = 1_699_920_000;
  const days = Array.from({ length: 14 }, (_, i) => start + i * 86_400);
  const items: Record<string, unknown> = {};
  for (const [idText, listed] of Object.entries(listedByItem)) {
    items[idText] = Array.from({ length: 14 }, (_, i) =>
      i < listed ? [1000, 1100, 1050, 5] : null,
    );
  }
  return { region: "eu", house: 11, days, fields: ["minp", "mkt", "med", "qty"], items };
}

export const ALL_LISTED: Record<number, number> = {
  7001: 14,
  7003: 14,
  7009: 14,
  7010: 14,
  7011: 14,
  14342: 14,
};

export function makeCraftClient(
  options: { soldPerDay7009?: number | null; listedDays7009?: number } = {},
): FakeUpstream {
  const client = new FakeUpstream();
  const rows = [
    itemRow({
      id: 7001,
      name: "Profit Potion",
      minp: 9000,
      mkt: 10000,
      med: 9500,
      qty: 20,
      sold_per_day: 3,
    }),
    itemRow({
      id: 7002,
      name: "Material A",
      minp: 900,
      mkt: 1000,
      med: 1100,
      qty: 5,
      sold_per_day: 2,
    }),
    itemRow({
      id: 3371,
      name: "Empty Vial",
      minp: 9999,
      mkt: 9999,
      med: 9999,
      qty: 50,
      sold_per_day: 2,
    }),
    itemRow({
      id: 7003,
      name: "Intermediate",
      minp: 4500,
      mkt: 5000,
      med: 4800,
      qty: 9,
      sold_per_day: 2,
    }),
    itemRow({
      id: 7004,
      name: "Raw Stuff",
      minp: 90,
      mkt: 100,
      med: 95,
      qty: 100,
      sold_per_day: 2,
    }),
    itemRow({
      id: 14342,
      name: "Mooncloth",
      minp: 7500,
      mkt: 8000,
      med: 7800,
      qty: 3,
      sold_per_day: 2,
    }),
    itemRow({
      id: 7009,
      name: "Yield Cake",
      minp: 5500,
      mkt: 6000,
      med: 5800,
      qty: 10,
      sold_per_day: options.soldPerDay7009 === undefined ? 2 : options.soldPerDay7009,
    }),
    itemRow({
      id: 7010,
      name: "Mystery Potion",
      minp: 5500,
      mkt: 6000,
      med: 5800,
      qty: 10,
      sold_per_day: 2,
    }),
    itemRow({
      id: 7011,
      name: "Mooncloth Charm",
      minp: 18000,
      mkt: 20000,
      med: 19000,
      qty: 4,
      sold_per_day: 2,
    }),
    itemRow({
      id: 7006,
      name: "Suffix Thing",
      bkey: "bonus-1",
      sfx: "of the Bear",
      minp: 100,
      mkt: 100,
      med: 100,
      qty: 7,
      sold_per_day: 2,
    }),
  ];
  client.itemRows = rows;
  client.recipesOverride = [
    recipeRow({
      spell: 101,
      name: "Profit Potion",
      product: 7001,
      reagents: [
        [7002, 2],
        [3371, 3],
        [7003, 1],
      ],
    }),
    recipeRow({ spell: 102, name: "Intermediate", product: 7003, reagents: [[7004, 4]] }),
    recipeRow({ spell: 103, name: "Loop A", product: 7007, reagents: [[7008, 1]] }),
    recipeRow({ spell: 104, name: "Loop B", product: 7008, reagents: [[7007, 1]] }),
    recipeRow({
      spell: 105,
      name: "Yield Cake",
      profession: "cooking",
      product: 7009,
      qty: 5,
      reagents: [[7004, 2]],
    }),
    recipeRow({ spell: 106, name: "Mystery Potion", product: 7010, reagents: [[7005, 1]] }),
    recipeRow({ spell: 107, name: "Suffix Thing", product: 7006, reagents: [[7004, 1]] }),
    recipeRow({
      spell: 108,
      name: "Mooncloth Charm",
      profession: "tailoring",
      product: 7011,
      reagents: [[14342, 1]],
    }),
    recipeRow({
      spell: 18560,
      name: "Mooncloth",
      profession: "tailoring",
      product: 14342,
      reagents: [[7004, 1]],
    }),
    recipeRow({
      spell: 109,
      name: "Enchant Test",
      profession: "enchanting",
      product: null,
      qty: null,
      reagents: [[7004, 1]],
    }),
  ];
  client.houseHistoryOverride = historyPayload({
    ...ALL_LISTED,
    7009: options.listedDays7009 ?? 14,
  });
  return client;
}

export function materialsOf(res: Record<string, unknown>): Array<Record<string, unknown>> {
  return res.materials as Array<Record<string, unknown>>;
}
