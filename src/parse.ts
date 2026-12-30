// Response validation (design D2/D4 risks): every upstream answer is
// checked field by field against the documented shape before any number
// is computed with. Only authoritative fields are required; undocumented
// extras are ignored, and a missing or mistyped authoritative field
// fails as `upstream` naming the exact path, never as invented data.

import {
  asArray,
  asRecord,
  columnIndex,
  copperOrNull,
  fail,
  intOrNull,
  numberOrNull,
  optCopperOrNullColumn,
  optInt,
  optString,
  parseFields,
  publishTimeOf,
  reqInt,
  reqString,
  signedNumberOrNull,
  stringOrNumberOrNull,
} from "./parse-shared.ts";
import {
  FACTIONS,
  type Faction,
  type HouseDayValue,
  type HouseHistorySnapshot,
  type HouseItemRow,
  type HouseItemsSnapshot,
  type HouseSet,
  type HousesResponse,
  type ItemHistoryResponse,
  type ItemResponse,
  REGIONS,
  type Recipe,
  type RecipesSnapshot,
  type Region,
  type SearchResponse,
  type TooltipResponse,
} from "./types.ts";

function parseFactionCounts(value: unknown, path: string): Record<Faction, number> {
  const record = asRecord(value, path);
  const counts = {} as Record<Faction, number>;
  for (const faction of FACTIONS) {
    counts[faction] = reqInt(record[faction], `${path}.${faction}`, { min: 0 });
  }
  return counts;
}

// /houses

export function parseHousesResponse(raw: unknown): HousesResponse {
  const root = asRecord(raw, "response");
  const updatedUnixSec = reqInt(root.updated, "updated", { min: 1 });
  const scannedUnixSec = optInt(root.scanned, "scanned", { min: 0 });

  let region: Region | undefined;
  if (root.region !== undefined) {
    const value = reqString(root.region, "region");
    if (!(REGIONS as readonly string[]).includes(value)) {
      fail("region", "eu or us");
    }
    region = value as Region;
  }
  const defaultSet = optString(root.default_set, "default_set");

  const rawSets = asArray(root.sets, "sets");
  if (rawSets.length === 0) fail("sets", "a non-empty array");

  const sets: HouseSet[] = rawSets.map((entry, i) => {
    const path = `sets[${i}]`;
    const set = asRecord(entry, path);
    const setName = reqString(set.set, `${path}.set`);
    if (!("ruleset" in set)) fail(`${path}.ruleset`, "a realm slug string or null");
    let ruleset: string | null;
    if (set.ruleset === null) {
      ruleset = null;
    } else {
      ruleset = reqString(set.ruleset, `${path}.ruleset`);
    }
    const label = reqString(set.label, `${path}.label`);
    let empty: boolean;
    if (set.empty === undefined) {
      empty = ruleset === null;
    } else if (typeof set.empty === "boolean") {
      empty = set.empty;
    } else {
      return fail(`${path}.empty`, "a boolean");
    }

    const housesRecord = asRecord(set.houses, `${path}.houses`);
    const houses = {} as Record<Faction, number | null>;
    for (const faction of FACTIONS) {
      const housePath = `${path}.houses.${faction}`;
      const value = housesRecord[faction];
      houses[faction] = value === null ? null : reqInt(value, housePath, { min: 1 });
    }

    const parsed: HouseSet = { set: setName, ruleset, label, empty, houses };
    if (set.listings !== undefined) {
      parsed.listings = parseFactionCounts(set.listings, `${path}.listings`);
    }
    if (set.n_items !== undefined) {
      parsed.nItems = parseFactionCounts(set.n_items, `${path}.n_items`);
    }
    if (set.updated !== undefined) {
      parsed.updatedUnixSec = reqInt(set.updated, `${path}.updated`, { min: 0 });
    }
    return parsed;
  });

  const response: HousesResponse = { updatedUnixSec, sets };
  if (region !== undefined) response.region = region;
  if (defaultSet !== undefined) response.defaultSet = defaultSet;
  if (scannedUnixSec !== undefined) response.scannedUnixSec = scannedUnixSec;
  return response;
}

// /items

const ITEMS_REQUIRED_COLUMNS = [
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
] as const;

export function parseHouseItemsResponse(raw: unknown): HouseItemsSnapshot {
  const root = asRecord(raw, "response");
  const fields = parseFields(root.fields, "fields");
  const col = new Map<string, number>();
  for (const name of ITEMS_REQUIRED_COLUMNS) {
    col.set(name, columnIndex(fields, name, "fields"));
  }
  const optionalCol = (name: string): number | undefined => {
    const index = fields.indexOf(name);
    return index >= 0 ? index : undefined;
  };
  // Sales columns are authoritative: a missing column fails upstream
  // naming it (null values in a present column remain allowed).
  const chg24Col = columnIndex(fields, "chg24", "fields");
  const soldPerDayCol = columnIndex(fields, "sold_per_day", "fields");
  const saleRateCol = columnIndex(fields, "sale_rate", "fields");
  const avgSaleCol = columnIndex(fields, "avg_sale", "fields");

  const rawRows = asArray(root.rows, "rows");
  const rows: HouseItemRow[] = rawRows.map((entry, i) => {
    const path = `rows[${i}]`;
    if (!Array.isArray(entry) || entry.length !== fields.length) {
      fail(path, `an array of ${fields.length} values (one per field)`);
    }
    const row = entry as readonly unknown[];
    const at = (name: (typeof ITEMS_REQUIRED_COLUMNS)[number]) => row[col.get(name) as number];

    const parsed: HouseItemRow = {
      id: reqInt(at("id"), `${path}.id`, { min: 1 }),
      bkey: reqString(at("bkey"), `${path}.bkey`, false),
      sfx: reqString(at("sfx"), `${path}.sfx`, false),
      name: reqString(at("name"), `${path}.name`),
      quality: reqInt(at("q"), `${path}.q`, { min: 0, max: 7 }),
      icon: at("icon") === null ? null : reqString(at("icon"), `${path}.icon`, false),
      itemClass: reqInt(at("cls"), `${path}.cls`, { min: 0 }),
      itemSubclass: reqInt(at("sub"), `${path}.sub`, { min: 0 }),
      itemLevel: reqInt(at("ilvl"), `${path}.ilvl`, { min: 0 }),
      requiredLevel: reqInt(at("req"), `${path}.req`, { min: 0 }),
      minPriceCopper: copperOrNull(at("minp"), `${path}.minp`),
      marketValueCopper: copperOrNull(at("mkt"), `${path}.mkt`),
      medianCopper: copperOrNull(at("med"), `${path}.med`),
      quantity: reqInt(at("qty"), `${path}.qty`, { min: 0 }),
      auctions: reqInt(at("n"), `${path}.n`, { min: 0 }),
    };

    parsed.change24Percent = signedNumberOrNull(row[chg24Col], `${path}.chg24`);
    const inv = optionalCol("inv");
    if (inv !== undefined) parsed.inventory = stringOrNumberOrNull(row[inv], `${path}.inv`);
    parsed.soldPerDay = numberOrNull(row[soldPerDayCol], `${path}.sold_per_day`);
    parsed.saleRate = numberOrNull(row[saleRateCol], `${path}.sale_rate`);
    parsed.avgSaleCopper = optCopperOrNullColumn(true, row[avgSaleCol], `${path}.avg_sale`);
    const nameEn = optionalCol("name_en");
    if (nameEn !== undefined) parsed.nameEn = reqString(row[nameEn], `${path}.name_en`);
    return parsed;
  });

  const byId = new Map<number, HouseItemRow[]>();
  for (const row of rows) {
    const group = byId.get(row.id);
    if (group) group.push(row);
    else byId.set(row.id, [row]);
  }

  const snapshot: HouseItemsSnapshot = { fields: [...fields], rows, byId };
  const published = publishTimeOf(root);
  if (published !== undefined) snapshot.updatedUnixSec = published;
  return snapshot;
}

// /history (whole house)

export function parseHouseHistoryResponse(raw: unknown): HouseHistorySnapshot {
  const root = asRecord(raw, "response");
  const fields = parseFields(root.fields, "fields");
  const minpCol = columnIndex(fields, "minp", "fields");
  const mktCol = columnIndex(fields, "mkt", "fields");
  const medCol = columnIndex(fields, "med", "fields");
  const qtyCol = columnIndex(fields, "qty", "fields");

  const rawDays = asArray(root.days, "days");
  const days = rawDays.map((day, i) => reqInt(day, `days[${i}]`, { min: 0 }));

  const itemsRecord = asRecord(root.items, "items");
  const byItemId = new Map<number, Array<HouseDayValue | null>>();
  for (const [key, value] of Object.entries(itemsRecord)) {
    const path = `items.${key}`;
    if (!/^\d+$/.test(key)) fail(path, "a numeric item id key");
    const id = Number(key);
    if (!Number.isSafeInteger(id) || id < 1) fail(path, "a positive numeric item id key");
    const entries = asArray(value, path);
    if (entries.length !== days.length) {
      fail(path, `an array of ${days.length} day entries (one per day)`);
    }
    const parsedDays: Array<HouseDayValue | null> = entries.map((entry, i) => {
      const dayPath = `${path}[${i}]`;
      if (entry === null) return null;
      if (!Array.isArray(entry) || entry.length !== fields.length) {
        fail(dayPath, `null or an array of ${fields.length} values (one per field)`);
      }
      const day = entry as readonly unknown[];
      return {
        // Daily minp is an integer lowest price; mkt/med/qty are day
        // averages upstream, so finite numbers (not just integers).
        minPriceCopper:
          day[minpCol] === null ? null : reqInt(day[minpCol], `${dayPath}.minp`, { min: 0 }),
        marketValueCopper: numberOrNull(day[mktCol], `${dayPath}.mkt`),
        medianCopper: numberOrNull(day[medCol], `${dayPath}.med`),
        quantity: numberOrNull(day[qtyCol], `${dayPath}.qty`),
      };
    });
    byItemId.set(id, parsedDays);
  }

  const snapshot: HouseHistorySnapshot = { days, fields: [...fields], byItemId };
  const published = publishTimeOf(root);
  if (published !== undefined) snapshot.updatedUnixSec = published;
  return snapshot;
}

// /recipes

export function parseRecipesResponse(raw: unknown): RecipesSnapshot {
  const root = asRecord(raw, "response");
  const rawRecipes = asArray(root.recipes, "recipes");

  const recipes: Recipe[] = rawRecipes.map((entry, i) => {
    const path = `recipes[${i}]`;
    const recipe = asRecord(entry, path);
    for (const key of [
      "recipe",
      "spell",
      "name",
      "profession",
      "product",
      "qty",
      "reagents",
      "taught_by",
      "skill",
      "yellow",
      "grey",
    ]) {
      if (!(key in recipe)) fail(`${path}.${key}`, "the documented recipe field");
    }
    const rawReagents = asArray(recipe.reagents, `${path}.reagents`);
    const reagents = rawReagents.map((reagent, j) => {
      const reagentPath = `${path}.reagents[${j}]`;
      if (!Array.isArray(reagent) || reagent.length !== 2) {
        fail(reagentPath, "a [item id, quantity] pair");
      }
      const pair = reagent as readonly unknown[];
      return [
        reqInt(pair[0], `${reagentPath}[0]`, { min: 1 }),
        reqInt(pair[1], `${reagentPath}[1]`, { min: 1 }),
      ] as const;
    });
    const rawTaughtBy = asArray(recipe.taught_by, `${path}.taught_by`);
    const taughtBy = rawTaughtBy.map((itemId, j) =>
      reqInt(itemId, `${path}.taught_by[${j}]`, { min: 1 }),
    );

    const productId = intOrNull(recipe.product, `${path}.product`, { min: 1 });
    // Live payloads: `qty` is null on exactly the recipes that make no
    // item (enchants, Basic Campfire). Null qty with a product is a
    // malformed payload, never a guessed yield of 1.
    let quantity: number | null;
    if (recipe.qty === null) {
      if (productId !== null)
        fail(`${path}.qty`, "a positive integer yield when product is present");
      quantity = null;
    } else {
      quantity = reqInt(recipe.qty, `${path}.qty`, { min: 1 });
    }
    return {
      recipeId: intOrNull(recipe.recipe, `${path}.recipe`, { min: 1 }),
      spell: reqInt(recipe.spell, `${path}.spell`, { min: 1 }),
      name: reqString(recipe.name, `${path}.name`),
      profession: reqString(recipe.profession, `${path}.profession`),
      productId,
      quantity,
      reagents,
      taughtBy,
      skill: intOrNull(recipe.skill, `${path}.skill`, { min: 0 }),
      yellow: intOrNull(recipe.yellow, `${path}.yellow`, { min: 0 }),
      grey: intOrNull(recipe.grey, `${path}.grey`, { min: 0 }),
    };
  });

  const professions: Record<string, string> = {};
  if (root.professions !== undefined) {
    const rawProfessions = asRecord(root.professions, "professions");
    for (const [key, value] of Object.entries(rawProfessions)) {
      professions[key] = reqString(value, `professions.${key}`);
    }
  }

  return { recipes, professions };
}

// /item/{id}

export function parseItemResponse(raw: unknown): ItemResponse {
  const root = asRecord(raw, "response");
  const itemRecord = asRecord(root.item, "item");
  const item = {
    id: reqInt(itemRecord.id, "item.id", { min: 1 }),
    name: reqString(itemRecord.name, "item.name"),
    quality: reqInt(itemRecord.q, "item.q", { min: 0, max: 7 }),
    itemLevel: reqInt(itemRecord.ilvl, "item.ilvl", { min: 0 }),
    requiredLevel: reqInt(itemRecord.req, "item.req", { min: 0 }),
    itemClass: reqInt(itemRecord.cls, "item.cls", { min: 0 }),
    itemSubclass: reqInt(itemRecord.sub, "item.sub", { min: 0 }),
  };
  const itemWithOptionals: ItemResponse["item"] = { ...item };
  if (itemRecord.inv !== undefined) {
    itemWithOptionals.inventory = stringOrNumberOrNull(itemRecord.inv, "item.inv");
  }
  if (itemRecord.icon !== undefined) {
    itemWithOptionals.icon =
      itemRecord.icon === null ? null : reqString(itemRecord.icon, "item.icon", false);
  }

  const rawPrices = asArray(root.prices, "prices");
  const prices = rawPrices.map((entry, i) => {
    const path = `prices[${i}]`;
    const price = asRecord(entry, path);
    const factionValue = reqString(price.faction, `${path}.faction`);
    if (!(FACTIONS as readonly string[]).includes(factionValue)) {
      fail(`${path}.faction`, `one of ${FACTIONS.join(", ")}`);
    }
    const parsed: ItemResponse["prices"][number] = {
      set: reqString(price.set, `${path}.set`),
      label: reqString(price.label, `${path}.label`),
      faction: factionValue as Faction,
      houseId: reqInt(price.house, `${path}.house`, { min: 1 }),
      bkey: reqString(price.bkey, `${path}.bkey`, false),
      sfx: reqString(price.sfx, `${path}.sfx`, false),
      publishedUnixSec: reqInt(price.ts, `${path}.ts`, { min: 0 }),
      minPriceCopper: copperOrNull(price.minp, `${path}.minp`),
      marketValueCopper: copperOrNull(price.mkt, `${path}.mkt`),
      medianCopper: copperOrNull(price.med, `${path}.med`),
      quantity: reqInt(price.qty, `${path}.qty`, { min: 0 }),
      auctions: reqInt(price.n, `${path}.n`, { min: 0 }),
    };
    if (price.scanned !== undefined) {
      parsed.scannedUnixSec = reqInt(price.scanned, `${path}.scanned`, { min: 0 });
    }
    return parsed;
  });

  if (!("tsm" in root)) fail("tsm", "an object or null");
  let tsm: ItemResponse["tsm"] = null;
  if (root.tsm !== null) {
    const tsmRecord = asRecord(root.tsm, "tsm");
    tsm = {
      soldPerDay:
        tsmRecord.sold_per_day === undefined
          ? undefined
          : numberOrNull(tsmRecord.sold_per_day, "tsm.sold_per_day"),
      saleRate:
        tsmRecord.sale_rate === undefined
          ? undefined
          : numberOrNull(tsmRecord.sale_rate, "tsm.sale_rate"),
      avgSaleCopper:
        tsmRecord.avg_sale === undefined
          ? undefined
          : numberOrNull(tsmRecord.avg_sale, "tsm.avg_sale"),
      marketCopper:
        tsmRecord.market === undefined ? undefined : numberOrNull(tsmRecord.market, "tsm.market"),
      historicalCopper:
        tsmRecord.historical === undefined
          ? undefined
          : numberOrNull(tsmRecord.historical, "tsm.historical"),
      publishedUnixSec:
        tsmRecord.ts === undefined ? undefined : intOrNull(tsmRecord.ts, "tsm.ts", { min: 0 }),
    };
  }

  return { item: itemWithOptionals, prices, tsm };
}

// /history/{id}

export function parseItemHistoryResponse(raw: unknown): ItemHistoryResponse {
  const root = asRecord(raw, "response");
  const fields = parseFields(root.fields, "fields");
  const tsCol = columnIndex(fields, "ts", "fields");
  const minpCol = columnIndex(fields, "minp", "fields");
  const mktCol = columnIndex(fields, "mkt", "fields");
  const medCol = columnIndex(fields, "med", "fields");
  const qtyCol = columnIndex(fields, "qty", "fields");

  const res = reqString(root.res, "res");
  if (res !== "1h" && res !== "1d") fail("res", '"1h" or "1d"');

  const rawPoints = asArray(root.points, "points");
  const points = rawPoints.map((entry, i) => {
    const path = `points[${i}]`;
    if (!Array.isArray(entry) || entry.length !== fields.length) {
      fail(path, `an array of ${fields.length} values (one per field)`);
    }
    const point = entry as readonly unknown[];
    return {
      tsUnixSec: reqInt(point[tsCol], `${path}.ts`, { min: 0 }),
      minPriceCopper: numberOrNull(point[minpCol], `${path}.minp`),
      marketValueCopper: numberOrNull(point[mktCol], `${path}.mkt`),
      medianCopper: numberOrNull(point[medCol], `${path}.med`),
      quantity: numberOrNull(point[qtyCol], `${path}.qty`),
    };
  });

  return { resolution: res, points };
}

// /search

export function parseSearchResponse(raw: unknown): SearchResponse {
  const root = asRecord(raw, "response");
  const query = reqString(root.q, "q", false);
  const rawItems = asArray(root.items, "items");
  const items = rawItems.map((entry, i) => {
    const path = `items[${i}]`;
    const item = asRecord(entry, path);
    const parsed: SearchResponse["items"][number] = {
      id: reqInt(item.id, `${path}.id`, { min: 1 }),
      name: reqString(item.name, `${path}.name`),
      quality: reqInt(item.q, `${path}.q`, { min: 0, max: 7 }),
    };
    if (item.url !== undefined) parsed.url = reqString(item.url, `${path}.url`, false);
    return parsed;
  });
  return { query, items };
}

// /item/{id}/tooltip

export function parseTooltipResponse(raw: unknown): TooltipResponse {
  const root = asRecord(raw, "response");
  const name = reqString(root.name, "name");
  const quality = reqInt(root.q, "q", { min: 0, max: 7 });

  const rawLines = asArray(root.lines, "lines");
  const lines = rawLines.map((entry, i) => {
    const path = `lines[${i}]`;
    const line = asRecord(entry, path);
    // Real line shapes: {"t","c"?,"r"?}, {"k":"hr"} with no `t` at
    // all, {"k":"desc","t":...}, {"k":"money","t":"Sell Price:","m":5000}.
    // `t` is therefore optional for every kind, but a present `t`/`m`
    // with a wrong type still fails upstream.
    const parsed: TooltipResponse["lines"][number] = {
      text: line.t === undefined ? null : reqString(line.t, `${path}.t`, false),
    };
    if (line.c !== undefined) parsed.color = reqString(line.c, `${path}.c`, false);
    if (line.r !== undefined) parsed.rightText = reqString(line.r, `${path}.r`, false);
    if (line.k !== undefined) parsed.kind = reqString(line.k, `${path}.k`, false);
    if (line.m !== undefined) parsed.amountCopper = reqInt(line.m, `${path}.m`, { min: 0 });
    return parsed;
  });

  const notes: string[] = [];
  if (root.notes !== undefined) {
    const rawNotes = asArray(root.notes, "notes");
    notes.push(...rawNotes.map((note, i) => reqString(note, `notes[${i}]`, false)));
  }

  const response: TooltipResponse = { name, quality, lines, notes };
  if (root.icon !== undefined) {
    response.icon = root.icon === null ? null : reqString(root.icon, "icon", false);
  }
  if (root.price !== undefined) {
    if (root.price === null) {
      response.price = null;
    } else {
      const price = asRecord(root.price, "price");
      response.price = {
        minPriceCopper: copperOrNull(price.minp, "price.minp"),
        marketValueCopper: copperOrNull(price.mkt, "price.mkt"),
        quantity: reqInt(price.qty, "price.qty", { min: 0 }),
        publishedUnixSec: reqInt(price.ts, "price.ts", { min: 0 }),
      };
    }
  }
  return response;
}
