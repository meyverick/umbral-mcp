import { describe, expect, test } from "bun:test";
import { type Config, parseConfig } from "../src/config.ts";
import { UmbralError } from "../src/errors.ts";
import { parseHousesResponse } from "../src/parse.ts";
import {
  findHouseLocation,
  marketFromHouseId,
  resolveItem,
  resolveMarket,
} from "../src/resolve.ts";
import type { HousesSnapshot } from "../src/store.ts";
import type { HouseItemRow, Region } from "../src/types.ts";
import { housesPayload } from "./fixtures.ts";

function configFrom(argv: readonly string[], env: Record<string, string | undefined>): Config {
  const parsed = parseConfig(argv, env);
  if (parsed.kind !== "ok") throw new Error("fixture config must parse as ok");
  return parsed.config;
}

class StubStore {
  calls: Region[] = [];
  payload: Record<string, unknown> = housesPayload();

  async getHouses(region: Region): Promise<HousesSnapshot> {
    this.calls.push(region);
    const data = parseHousesResponse(this.payload);
    return { region, data, checkedAtMs: 0, updatedUnixSec: data.updatedUnixSec, generation: 1 };
  }
}

async function errorOf(promise: Promise<unknown>): Promise<UmbralError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(UmbralError);
    return err as UmbralError;
  }
  throw new Error("expected rejection");
}

function catchUmbral(fn: () => unknown): UmbralError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(UmbralError);
    return err as UmbralError;
  }
  throw new Error("expected an UmbralError");
}

function makeRow(partial: Partial<HouseItemRow>): HouseItemRow {
  return {
    id: 1,
    bkey: "",
    sfx: "",
    name: "Item",
    quality: 3,
    itemClass: 7,
    itemSubclass: 10,
    itemLevel: 50,
    requiredLevel: 50,
    minPriceCopper: 100,
    marketValueCopper: 120,
    medianCopper: 110,
    quantity: 5,
    auctions: 2,
    ...partial,
  };
}

describe("resolveMarket", () => {
  test("missing market fails market_not_set before any upstream work", async () => {
    const store = new StubStore();
    const err = await errorOf(resolveMarket({}, { config: configFrom([], {}), store }));
    expect(err.code).toBe("market_not_set");
    expect(err.message).toContain("region");
    expect(err.message).toContain("UMBRAL_REGION");
    expect(err.message).toContain("UMBRAL_REALM");
    expect(err.message).toContain("UMBRAL_FACTION");
    expect(store.calls).toEqual([]);
  });

  test("a single missing dimension is named", async () => {
    const store = new StubStore();
    const err = await errorOf(
      resolveMarket({ region: "eu", realm: "pvp" }, { config: configFrom([], {}), store }),
    );
    expect(err.code).toBe("market_not_set");
    expect(err.message).toContain("faction");
    expect(err.message).toContain("UMBRAL_FACTION");
    expect(store.calls).toEqual([]);
  });

  test("configured market is used and named in the selection", async () => {
    const store = new StubStore();
    const market = await resolveMarket(
      {},
      {
        config: configFrom([], {
          UMBRAL_REGION: "eu",
          UMBRAL_REALM: "pvp",
          UMBRAL_FACTION: "horde",
        }),
        store,
      },
    );
    expect(market).toMatchObject({
      region: "eu",
      realm: "pvp",
      faction: "horde",
      houseId: 2,
      set: "A",
      label: "PvP",
    });
    expect(store.calls).toEqual(["eu"]);
  });

  test("arguments override configuration, including neutral Blackwater", async () => {
    const store = new StubStore();
    const market = await resolveMarket(
      { faction: "neutral" },
      {
        config: configFrom([], {
          UMBRAL_REGION: "eu",
          UMBRAL_REALM: "normal",
          UMBRAL_FACTION: "horde",
        }),
        store,
      },
    );
    expect(market.houseId).toBe(13);
    expect(market.faction).toBe("neutral");
  });

  test("the pve alias resolves through the normal slug in /houses", async () => {
    const store = new StubStore();
    const market = await resolveMarket(
      { region: "eu", realm: "pve", faction: "alliance" },
      { config: configFrom([], {}), store },
    );
    expect(market.realm).toBe("normal");
    expect(market.set).toBe("B");
    expect(market.houseId).toBe(11);
  });

  test("invalid arguments fail validation before any upstream work", async () => {
    const store = new StubStore();
    const err = await errorOf(
      resolveMarket(
        { region: "moon", realm: "pvp", faction: "horde" },
        {
          config: configFrom([], {
            UMBRAL_REGION: "eu",
            UMBRAL_REALM: "pvp",
            UMBRAL_FACTION: "horde",
          }),
          store,
        },
      ),
    );
    expect(err.code).toBe("validation");
    expect(err.message).toContain("region");
    expect(store.calls).toEqual([]);
  });

  test("an invalid configured value fails validation naming its variable", async () => {
    const store = new StubStore();
    const err = await errorOf(
      resolveMarket(
        {},
        {
          config: configFrom([], {
            UMBRAL_REGION: "moon",
            UMBRAL_REALM: "pvp",
            UMBRAL_FACTION: "horde",
          }),
          store,
        },
      ),
    );
    expect(err.code).toBe("validation");
    expect(err.message).toContain("UMBRAL_REGION");
    expect(store.calls).toEqual([]);
  });

  test("a valid argument overrides an invalid configured value", async () => {
    const store = new StubStore();
    const market = await resolveMarket(
      { region: "eu" },
      {
        config: configFrom([], {
          UMBRAL_REGION: "moon",
          UMBRAL_REALM: "rp",
          UMBRAL_FACTION: "neutral",
        }),
        store,
      },
    );
    expect(market.region).toBe("eu");
    expect(market.houseId).toBe(33);
    expect(store.calls).toEqual(["eu"]);
  });

  test("an empty realm type is refused instead of guessed around", async () => {
    const store = new StubStore();
    const payload = housesPayload() as { sets: Array<Record<string, unknown>> };
    const pveSet = payload.sets[1] as Record<string, unknown>;
    pveSet.empty = true;
    store.payload = payload;
    const err = await errorOf(
      resolveMarket(
        { region: "eu", realm: "normal", faction: "alliance" },
        { config: configFrom([], {}), store },
      ),
    );
    expect(err.code).toBe("not_found");
    expect(err.message).toContain("empty");
  });

  test("reverse house lookup goes through /houses both ways", () => {
    const houses = parseHousesResponse(housesPayload());
    const location = findHouseLocation(houses, "eu", 13);
    expect(location).toMatchObject({ faction: "neutral", set: "B", ruleset: "normal" });
    expect(marketFromHouseId(houses, "eu", 42)).toMatchObject({
      realm: "rppvp",
      faction: "horde",
      houseId: 42,
    });
    expect(catchUmbral(() => marketFromHouseId(houses, "eu", 999)).code).toBe("not_found");
    expect(catchUmbral(() => marketFromHouseId(houses, "eu", 21)).code).toBe("not_found");
  });
});

describe("resolveItem", () => {
  const rows: HouseItemRow[] = [
    makeRow({ id: 12360, name: "Arcanite Bar", bkey: "b1", sfx: "of the Bear" }),
    makeRow({ id: 12360, name: "Arcanite Bar", bkey: "b2", sfx: "of the Tiger" }),
    makeRow({ id: 12809, name: "Thorium Bar" }),
    makeRow({ id: 12810, name: "Thorium Ore" }),
    makeRow({ id: 12811, name: "Thoriumrod" }),
  ];

  test("numeric ids are accepted as numbers and strings, listed or not", () => {
    expect(resolveItem(12360, rows)).toMatchObject({ id: 12360, rows: expect.any(Array) });
    expect(resolveItem(12360, rows).rows).toHaveLength(2);
    expect(resolveItem(" 012360 ", rows).id).toBe(12360);
    const unlisted = resolveItem(999999, rows);
    expect(unlisted.id).toBe(999999);
    expect(unlisted.rows).toEqual([]);
    expect(unlisted.url).toBe("https://umbralmarket.com/forever/item/999999");
  });

  test("an exact case-insensitive name resolves across variants", () => {
    const resolved = resolveItem("arcanite BAR", rows);
    expect(resolved.id).toBe(12360);
    expect(resolved.name).toBe("Arcanite Bar");
    expect(resolved.rows).toHaveLength(2);
  });

  test("a partial-only name is ambiguous with a bounded candidate list", () => {
    const err = catchUmbral(() => resolveItem("thorium", rows));
    expect(err.code).toBe("ambiguous_item");
    expect(err.candidates?.map((c) => c.id)).toEqual([12809, 12810, 12811]);
    expect(err.message).toContain("12809 Thorium Bar");
    expect(err.hint).toContain("umbral_search");
  });

  test("ambiguity lists at most ten candidates", () => {
    const many = Array.from({ length: 15 }, (_, i) =>
      makeRow({ id: 1000 + i, name: `Relic Number ${i}` }),
    );
    const err = catchUmbral(() => resolveItem("relic", many));
    expect(err.code).toBe("ambiguous_item");
    expect(err.candidates).toHaveLength(10);
    expect(err.message).toContain("and 5 more");
  });

  test("the same exact name on two ids is ambiguous, never picked", () => {
    const twins = [makeRow({ id: 5, name: "Twin Blade" }), makeRow({ id: 9, name: "twin blade" })];
    const err = catchUmbral(() => resolveItem("Twin Blade", twins));
    expect(err.code).toBe("ambiguous_item");
    expect(err.candidates?.map((c) => c.id)).toEqual([5, 9]);
  });

  test("an unknown name is not_found suggesting search", () => {
    const err = catchUmbral(() => resolveItem("Definitely Not Real", rows));
    expect(err.code).toBe("not_found");
    expect(err.hint).toContain("umbral_search");
  });

  test("invalid item inputs are validation errors", () => {
    for (const bad of ["", "   ", 0, -3, 1.5, null, undefined, {}, []]) {
      expect(catchUmbral(() => resolveItem(bad, rows)).code).toBe("validation");
    }
  });
});
