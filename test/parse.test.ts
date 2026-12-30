import { describe, expect, test } from "bun:test";
import { UmbralError } from "../src/errors.ts";
import {
  parseHouseHistoryResponse,
  parseHouseItemsResponse,
  parseHousesResponse,
  parseItemHistoryResponse,
  parseItemResponse,
  parseRecipesResponse,
  parseSearchResponse,
  parseTooltipResponse,
} from "../src/parse.ts";
import {
  houseHistoryPayload,
  housesPayload,
  itemRow,
  itemsPayload,
  recipesPayload,
} from "./fixtures.ts";

function catchUmbral(fn: () => unknown): UmbralError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(UmbralError);
    return err as UmbralError;
  }
  throw new Error("expected an UmbralError");
}

describe("response validation", () => {
  test("parses the live-shaped /houses answer including the reserved set", () => {
    const parsed = parseHousesResponse(housesPayload());
    expect(parsed.region).toBe("eu");
    expect(parsed.defaultSet).toBe("B");
    expect(parsed.sets).toHaveLength(5);
    const reserved = parsed.sets[2];
    expect(reserved?.ruleset).toBeNull();
    expect(reserved?.empty).toBe(true);
    expect(reserved?.houses.neutral).toBe(23);
    const pve = parsed.sets[1];
    expect(pve?.ruleset).toBe("normal");
    expect(pve?.listings?.alliance).toBe(100);
    expect(pve?.nItems?.horde).toBe(45);
    expect(pve?.updatedUnixSec).toBe(1_700_000_000);
  });

  test("a missing authoritative field fails as upstream naming the field", () => {
    const missingUpdated = housesPayload();
    delete missingUpdated.updated;
    const err = catchUmbral(() => parseHousesResponse(missingUpdated));
    expect(err.code).toBe("upstream");
    expect(err.message).toContain("updated");

    const badHouse = housesPayload() as { sets: Array<{ houses: Record<string, unknown> }> };
    const first = badHouse.sets[0] as { houses: Record<string, unknown> };
    first.houses.horde = "not-a-number";
    const err2 = catchUmbral(() => parseHousesResponse(badHouse));
    expect(err2.message).toContain("sets[0].houses.horde");
  });

  test("item variants are kept separate, never merged", () => {
    const payload = itemsPayload([
      itemRow({ bkey: "bonus-1", sfx: "of the Bear", name: "Boots of the Bear" }),
      itemRow({ bkey: "bonus-2", sfx: "of the Tiger", name: "Boots of the Tiger" }),
      itemRow(),
    ]);
    const parsed = parseHouseItemsResponse(payload);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.byId.get(12360)).toHaveLength(3);
    expect(parsed.rows.map((row) => row.sfx)).toEqual(["of the Bear", "of the Tiger", ""]);
    const plain = parsed.rows[2];
    expect(plain?.minPriceCopper).toBe(400000);
    expect(plain?.marketValueCopper).toBe(420000);
  });

  test("compact rows are mapped by field name, not fixed position", () => {
    const fields = [...(itemsPayload().fields as string[])].reverse();
    const byField = Object.fromEntries(
      (itemsPayload().fields as string[]).map((field, i) => [field, (itemRow() as unknown[])[i]]),
    );
    const reversedRow = fields.map((field) => byField[field]);
    const parsed = parseHouseItemsResponse({ fields, rows: [reversedRow] });
    expect(parsed.rows[0]?.name).toBe("Arcanite Bar");
    expect(parsed.rows[0]?.minPriceCopper).toBe(400000);
  });

  test("a missing price column or fractional copper fails naming the field", () => {
    const withoutMkt = itemsPayload() as { fields: string[]; rows: unknown[][] };
    const mktIndex = withoutMkt.fields.indexOf("mkt");
    withoutMkt.fields.splice(mktIndex, 1);
    for (const row of withoutMkt.rows) row.splice(mktIndex, 1);
    const err = catchUmbral(() => parseHouseItemsResponse(withoutMkt));
    expect(err.code).toBe("upstream");
    expect(err.message).toContain("mkt");

    const fractional = itemsPayload([itemRow({ minp: 12.5 })]);
    expect(catchUmbral(() => parseHouseItemsResponse(fractional)).message).toContain(
      "rows[0].minp",
    );

    const short = itemsPayload([itemRow().slice(0, 5)]);
    expect(catchUmbral(() => parseHouseItemsResponse(short)).code).toBe("upstream");
  });

  test("live /items shapes: negative/null chg24 parses and publish time comes from ts", () => {
    const parsed = parseHouseItemsResponse(
      itemsPayload([itemRow({ chg24: -250 }), itemRow({ chg24: null }), itemRow({ chg24: 12.5 })]),
    );
    expect(parsed.rows.map((row) => row.change24Percent)).toEqual([-250, null, 12.5]);
    expect(parsed.updatedUnixSec).toBe(1_700_000_000);
    expect(parseHouseItemsResponse(itemsPayload([itemRow()], 1_700_000_999)).updatedUnixSec).toBe(
      1_700_000_999,
    );
    expect(parseHouseHistoryResponse(houseHistoryPayload()).updatedUnixSec).toBe(1_700_006_400);
  });

  test("parses recipes (null product/recipe/qty allowed only together) and regime-shaped fields", () => {
    const parsed = parseRecipesResponse(recipesPayload());
    expect(parsed.recipes).toHaveLength(3);
    expect(parsed.recipes[0]?.reagents).toEqual([
      [12360, 4],
      [12809, 2],
    ]);
    expect(parsed.recipes[0]?.quantity).toBe(1);
    expect(parsed.recipes[1]?.productId).toBeNull();
    expect(parsed.recipes[1]?.recipeId).toBeNull();
    expect(parsed.recipes[1]?.quantity).toBeNull();
    // The enchant also makes no item: product and qty are both null.
    expect(parsed.recipes[2]?.productId).toBeNull();
    expect(parsed.recipes[2]?.quantity).toBeNull();
    expect(parsed.professions.blacksmithing).toBe("Blacksmithing");

    const nullQtyWithProduct = recipesPayload() as { recipes: Array<Record<string, unknown>> };
    (nullQtyWithProduct.recipes[0] as Record<string, unknown>).qty = null;
    expect(catchUmbral(() => parseRecipesResponse(nullQtyWithProduct)).message).toContain(
      "recipes[0].qty",
    );

    const broken = recipesPayload() as { recipes: Array<Record<string, unknown>> };
    delete (broken.recipes[0] as Record<string, unknown>).spell;
    expect(catchUmbral(() => parseRecipesResponse(broken)).message).toContain("recipes[0].spell");
  });

  test("parses house history with null days and averaged daily values", () => {
    const parsed = parseHouseHistoryResponse(houseHistoryPayload());
    expect(parsed.days).toHaveLength(2);
    expect(parsed.byItemId.get(12360)?.[1]).toBeNull();
    expect(parsed.byItemId.get(12809)?.[1]?.marketValueCopper).toBe(1250.25);
  });

  test("parses item, item history, search and tooltip contracts", () => {
    const item = parseItemResponse({
      item: {
        id: 12360,
        name: "Arcanite Bar",
        q: 3,
        ilvl: 50,
        req: 50,
        cls: 7,
        sub: 10,
        inv: "Bag",
        icon: "inv_ingot_08",
      },
      prices: [
        {
          set: "B",
          label: "PvE",
          faction: "alliance",
          house: 11,
          bkey: "",
          sfx: "",
          ts: 1_700_000_000,
          scanned: 1_700_000_060,
          minp: 400000,
          mkt: null,
          med: 410000,
          qty: 12,
          n: 3,
        },
      ],
      tsm: null,
    });
    expect(item.item.name).toBe("Arcanite Bar");
    expect(item.prices[0]?.marketValueCopper).toBeNull();
    expect(item.tsm).toBeNull();

    const history = parseItemHistoryResponse({
      fields: ["ts", "minp", "mkt", "med", "qty"],
      points: [[1_700_000_000, 400000, 420000, 410000, 12]],
      res: "1h",
    });
    expect(history.resolution).toBe("1h");
    expect(history.points[0]?.tsUnixSec).toBe(1_700_000_000);

    const search = parseSearchResponse({
      q: "thorium",
      items: [
        {
          id: 12809,
          name: "Thorium Bar",
          q: 3,
          url: "https://umbralmarket.com/forever/item/12809",
        },
      ],
    });
    expect(search.items[0]?.name).toBe("Thorium Bar");

    const tooltip = parseTooltipResponse({
      name: "Arcanite Bar",
      q: 3,
      icon: "inv_ingot_08",
      // Real shapes: {t,c?}, {k:"hr"} with no t, {k:"desc",t},
      // {k:"money",t,m} with integer copper in the undocumented `m`.
      lines: [
        { t: "Arcanite Bar", c: "#ffd100" },
        { k: "hr" },
        { k: "desc", t: "A solid bar of arcanite." },
        { k: "money", t: "Sell Price:", m: 5000 },
        { t: "Requires Level 50", r: "50" },
      ],
      notes: [],
      price: { minp: 400000, mkt: 420000, qty: 12, ts: 1_700_000_000 },
    });
    expect(tooltip.lines).toHaveLength(5);
    expect(tooltip.lines[0]).toEqual({ text: "Arcanite Bar", color: "#ffd100" });
    expect(tooltip.lines[1]).toEqual({ text: null, kind: "hr" });
    expect(tooltip.lines[2]).toEqual({ text: "A solid bar of arcanite.", kind: "desc" });
    expect(tooltip.lines[3]).toEqual({
      text: "Sell Price:",
      kind: "money",
      amountCopper: 5000,
    });
    expect(tooltip.lines[4]).toEqual({ text: "Requires Level 50", rightText: "50" });
    expect(tooltip.price?.publishedUnixSec).toBe(1_700_000_000);
  });

  test("tooltip lines: t optional for every kind, m preserved, wrong t/m types fail upstream", () => {
    const withLines = (lines: readonly unknown[]) => () =>
      parseTooltipResponse({ name: "X", q: 1, lines, notes: [] });

    // No t on any kind parses with text null; a money line keeps its amount.
    const parsed = withLines([
      { k: "sp" },
      { k: "set" },
      { k: "hr" },
      { k: "money", m: 0 },
      { t: "" },
    ])();
    expect(parsed.lines.map((line) => line.text)).toEqual([null, null, null, null, ""]);
    expect(parsed.lines[3]?.amountCopper).toBe(0);

    for (const [lines, path] of [
      [[{ t: 7 }], "lines[0].t"],
      [[{ t: null }], "lines[0].t"],
      [[{ k: "money", t: "Sell Price:", m: "5000" }], "lines[0].m"],
      [[{ k: "money", t: "Sell Price:", m: 12.5 }], "lines[0].m"],
      [[{ k: "money", t: "Sell Price:", m: -1 }], "lines[0].m"],
      [[{ k: "money", t: "Sell Price:", m: null }], "lines[0].m"],
    ] as const) {
      const err = catchUmbral(withLines(lines));
      expect(err.code).toBe("upstream");
      expect(err.message).toContain(path);
    }
  });
});
