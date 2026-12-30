import { describe, expect, test } from "bun:test";

import { compareHousesTool } from "../src/tools/compare-houses.ts";
import { dealsTool } from "../src/tools/deals.ts";
import { marketSummaryTool } from "../src/tools/market-summary.ts";
import { trendsTool } from "../src/tools/trends.ts";
import { errorOf, FakeUpstream, FULL_MARKET, makeDeps, rowsOf } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

type DayValue = [number, number, number, number] | null;

function historyPayload(
  daysCount: number,
  items: Record<number, DayValue[]>,
  ts?: number,
): Record<string, unknown> {
  const start = 1_699_920_000;
  const days = Array.from({ length: daysCount }, (_, i) => start + i * 86_400);
  const latest = ts ?? (days[days.length - 1] as number);
  const itemsRecord: Record<string, DayValue[]> = {};
  for (const [id, values] of Object.entries(items)) itemsRecord[id] = values;
  return {
    region: "eu",
    house: 11,
    days,
    fields: ["minp", "mkt", "med", "qty"],
    items: itemsRecord,
    ts: latest,
    scanned: latest + 60,
  };
}

function filled(daysCount: number, mkt: number, qty = 5): DayValue[] {
  return Array.from({ length: daysCount }, () => [mkt, mkt, mkt, qty] as DayValue);
}

describe("umbral_deals", () => {
  function makeDealsClient(): FakeUpstream {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({
        id: 601,
        name: "Deal X",
        minp: 600,
        mkt: 1000,
        med: 950,
        qty: 20,
        sold_per_day: 3,
      }),
      itemRow({
        id: 602,
        name: "Full Price Y",
        minp: 900,
        mkt: 1000,
        med: 1000,
        qty: 20,
        sold_per_day: 3,
      }),
      itemRow({
        id: 603,
        name: "Rare Z",
        minp: 500,
        mkt: 1000,
        med: 1000,
        qty: 20,
        sold_per_day: 0.5,
      }),
      itemRow({
        id: 604,
        name: "Thin W",
        minp: 500,
        mkt: 1000,
        med: 1000,
        qty: 20,
        sold_per_day: 3,
      }),
      itemRow({
        id: 605,
        name: "No History U",
        minp: 100,
        mkt: 1000,
        med: 1000,
        qty: 20,
        sold_per_day: 3,
      }),
      itemRow({
        id: 606,
        name: "Suffix V",
        bkey: "bonus-1",
        minp: 100,
        mkt: 100,
        med: 100,
        qty: 9,
        sold_per_day: 3,
      }),
    ];
    const wValues: DayValue[] = Array.from({ length: 15 }, (_, i) =>
      i >= 12 ? [1000, 1000, 1000, 5] : null,
    );
    client.houseHistoryOverride = historyPayload(15, {
      601: [...filled(14, 1000), [600, 600, 600, 5]],
      602: filled(15, 1000),
      603: filled(15, 1000),
      604: wValues,
      // 605 intentionally absent from history.
    });
    return client;
  }

  test("discounted item appears with usual price, discount and resale profit; thin/no-history counted", async () => {
    const deps = makeDeps(makeDealsClient());
    const res = await dealsTool.handler(deps, { ...FULL_MARKET });
    const rows = rowsOf(res);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 601,
      lowest_price: 600,
      usual_price: 1000,
      market_value: 1000,
      market_value_text: "10s 0c",
      discount_percent: 40,
      profit: 350,
      listed_quantity: 20,
      sales_per_day: 3,
    });
    expect(res.notes).toContain(
      "profit assumes the price returns to usual_price; compare it with market_value (the current market value).",
    );
    expect(dealsTool.description).toContain("market_value");
    expect(dealsTool.description).toContain("profit assumes the price returns to usual_price");
    expect(res.auction_cut_percent).toBe(5);
    expect(res.buy_price_basis).toBe("lowest_buyout");
    expect(res.usual_price_basis).toBe("median_daily_market_value_previous_14_days");
    expect(rows[0]).toMatchObject({
      buy_price_basis: "lowest_buyout",
      usual_price_basis: "median_daily_market_value_previous_14_days",
    });
    const skipped = res.skipped as Record<string, number>;
    expect(skipped.thin_sold_per_day).toBe(1);
    expect(skipped.thin_listed_days).toBe(1);
    expect(skipped.no_usual_price).toBe(1);
    expect(skipped.no_lowest_price).toBe(1);
    expect(skipped.below_min_discount).toBe(1);
  });

  test("a deal row with no current market value reports market_value nulls", async () => {
    const client = makeDealsClient();
    client.itemRows = [
      itemRow({
        id: 607,
        name: "No Market Value",
        minp: 600,
        mkt: null,
        med: 950,
        qty: 20,
        sold_per_day: 3,
      }),
    ];
    client.houseHistoryOverride = historyPayload(15, {
      607: [...filled(14, 1000), [600, 600, 600, 5]],
    });
    const res = await dealsTool.handler(makeDeps(client), { ...FULL_MARKET });
    const rows = rowsOf(res);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 607,
      lowest_price: 600,
      usual_price: 1000,
      market_value: null,
      market_value_text: null,
    });
  });

  test("min_discount filters, and out-of-range discounts are validation errors", async () => {
    const deps = makeDeps(makeDealsClient());
    const strict = await dealsTool.handler(deps, { ...FULL_MARKET, min_discount: 50 });
    expect(rowsOf(strict)).toHaveLength(0);
    const err = await errorOf(dealsTool.handler(deps, { ...FULL_MARKET, min_discount: 101 }));
    expect(err.code).toBe("validation");
    expect(err.message).toContain("min_discount");
  });
});

describe("umbral_trends", () => {
  function makeTrendsClient(): FakeUpstream {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({ id: 701, name: "Riser", mkt: 200, minp: 190, med: 200, qty: 10, sold_per_day: 2 }),
      itemRow({ id: 702, name: "Faller", mkt: 100, minp: 90, med: 100, qty: 10, sold_per_day: 2 }),
      itemRow({ id: 703, name: "Holey", mkt: 150, minp: 140, med: 150, qty: 10, sold_per_day: 2 }),
      itemRow({
        id: 704,
        name: "Rare Riser",
        mkt: 200,
        minp: 190,
        med: 200,
        qty: 10,
        sold_per_day: 0.5,
      }),
    ];
    const series = (values: Array<number | null>): DayValue[] =>
      values.map((mkt) => (mkt === null ? null : [mkt, mkt, mkt, 5]));
    client.houseHistoryOverride = historyPayload(7, {
      701: series([100, 100, 100, 999, 200, 200, 200]),
      702: series([200, 200, 200, 50, 100, 100, 100]),
      703: series([null, null, null, 100, 100, 100, 100]),
      704: series([100, 100, 100, 999, 200, 200, 200]),
    });
    return client;
  }

  test("riser and faller in separate sections with both medians and percent change; missing end and thin counted", async () => {
    const deps = makeDeps(makeTrendsClient());
    const res = await trendsTool.handler(deps, { ...FULL_MARKET });
    const risers = res.risers as Array<Record<string, unknown>>;
    const fallers = res.fallers as Array<Record<string, unknown>>;
    expect(risers.map((r) => [r.id, r.direction, r.change_percent])).toEqual([
      [701, "rising", 100],
    ]);
    expect(fallers.map((r) => [r.id, r.direction, r.change_percent])).toEqual([
      [702, "falling", -50],
    ]);
    expect(risers[0]).toMatchObject({ first_median: 100, last_median: 200 });
    expect(res.risers_page).toMatchObject({ total: 1, has_more: false, next_offset: null });
    expect(res.fallers_page).toMatchObject({ total: 1, has_more: false, next_offset: null });
    const skipped = res.skipped as Record<string, number>;
    expect(skipped.missing_end).toBe(1);
    expect(skipped.thin_sold_per_day).toBe(1);
    expect(res.window_days).toBe(7);
    expect(JSON.stringify(res).length).toBeLessThanOrEqual(60_000);
  });

  test("window bounds are validated (minimum 6, maximum 45)", async () => {
    const deps = makeDeps(makeTrendsClient());
    const tooSmall = await errorOf(trendsTool.handler(deps, { ...FULL_MARKET, window: 5 }));
    expect(tooSmall.code).toBe("validation");
    expect(tooSmall.message).toContain("window");
    const tooBig = await errorOf(trendsTool.handler(deps, { ...FULL_MARKET, window: 46 }));
    expect(tooBig.code).toBe("validation");
    expect(tooBig.message).toContain("window");
  });
});

describe("umbral_compare_houses", () => {
  function makeCompareClient(): FakeUpstream {
    const client = new FakeUpstream();
    client.itemRowsBySetFaction = {
      "B:horde": [
        itemRow({
          id: 501,
          name: "Gap Item",
          minp: 100,
          mkt: 1000,
          med: 1000,
          qty: 10,
          sold_per_day: 2,
        }),
        itemRow({
          id: 502,
          name: "Thin Sell",
          minp: 100,
          mkt: 1000,
          med: 1000,
          qty: 10,
          sold_per_day: 2,
        }),
      ],
      "B:neutral": [
        itemRow({
          id: 501,
          name: "Gap Item",
          minp: 900,
          mkt: 2000,
          med: 2000,
          qty: 10,
          sold_per_day: 2,
        }),
        itemRow({
          id: 502,
          name: "Thin Sell",
          minp: 100,
          mkt: 5000,
          med: 5000,
          qty: 10,
          sold_per_day: 2,
        }),
      ],
      "B:alliance": [
        itemRow({
          id: 501,
          name: "Gap Item",
          minp: 100,
          mkt: 1000,
          med: 1000,
          qty: 10,
          sold_per_day: 2,
        }),
      ],
    };
    const thinNeutral: DayValue[] = Array.from({ length: 15 }, (_, i) =>
      i >= 12 ? ([5000, 5000, 5000, 5] as DayValue) : null,
    );
    client.historyByHouse = {
      12: historyPayload(15, { 501: filled(15, 1000), 502: filled(15, 1000) }),
      13: historyPayload(15, { 501: filled(15, 2000), 502: thinNeutral }),
      11: historyPayload(15, { 501: filled(15, 1000) }),
    };
    return client;
  }

  test("both directions listed with buy/sell houses and gains; thin sell-side skipped", async () => {
    const deps = makeDeps(makeCompareClient());
    const res = await compareHousesTool.handler(deps, {
      region: "eu",
      realm: "pve",
      faction: "horde",
    });
    const rows = rowsOf(res);
    const gapRows = rows.filter((r) => r.id === 501);
    expect(gapRows).toHaveLength(2);
    expect(gapRows[0]).toMatchObject({
      buy_house_id: 12,
      buy_faction: "horde",
      sell_house_id: 13,
      sell_faction: "neutral",
      lowest_price: 100,
      sell_price: 2000,
      proceeds: 1700,
      gain: 1600,
      sell_listed_quantity: 10,
      sell_auctions: 3,
      sell_usual_price: 2000,
    });
    expect(gapRows[1]).toMatchObject({ buy_house_id: 13, sell_house_id: 12, gain: 50 });
    // 502 selling into neutral is thin on the sell side; the reverse direction lists.
    const thinRows = rows.filter((r) => r.id === 502);
    expect(thinRows).toHaveLength(1);
    expect(thinRows[0]).toMatchObject({ buy_house_id: 13, sell_house_id: 12, gain: 850 });
    expect((res.skipped as Record<string, number>).thin_listed_days).toBe(1);
    expect(res.notes).toEqual(["Sales per day figures are region-wide estimates."]);
  });

  test("Alliance-to-Horde says a character of each faction is needed", async () => {
    const deps = makeDeps(makeCompareClient());
    const res = await compareHousesTool.handler(deps, {
      region: "eu",
      realm: "pve",
      faction: "alliance",
      compare_with: "horde",
    });
    expect(res.notes).toContain(
      "A character of each faction is needed to buy and sell across these houses.",
    );
  });

  test("compare_with is required for neutral and must differ from the chosen faction", async () => {
    const deps = makeDeps(makeCompareClient());
    const missing = await errorOf(
      compareHousesTool.handler(deps, { region: "eu", realm: "pve", faction: "neutral" }),
    );
    expect(missing.code).toBe("validation");
    expect(missing.message).toContain("compare_with");
    const same = await errorOf(
      compareHousesTool.handler(deps, {
        region: "eu",
        realm: "pve",
        faction: "horde",
        compare_with: "horde",
      }),
    );
    expect(same.code).toBe("validation");
    expect(same.message).toContain("compare_with");
  });
});

describe("umbral_market_summary", () => {
  test("counts, risers/fallers and most-traded are capped by limit with hand-computed values", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({
        id: 801,
        name: "A",
        chg24: 50,
        mkt: 1000,
        minp: 900,
        qty: 10,
        n: 3,
        sold_per_day: 2,
      }),
      itemRow({
        id: 801,
        name: "A",
        bkey: "bonus-1",
        sfx: "of the Bear",
        chg24: 50,
        mkt: 1100,
        minp: 950,
        qty: 2,
        n: 5,
        sold_per_day: 2,
      }),
      itemRow({
        id: 802,
        name: "B",
        chg24: -30,
        mkt: 2000,
        minp: 1900,
        qty: 5,
        n: 2,
        sold_per_day: 1,
      }),
      itemRow({
        id: 803,
        name: "C",
        chg24: 10,
        mkt: 500,
        minp: 450,
        qty: 7,
        n: 4,
        sold_per_day: 10,
      }),
      itemRow({
        id: 804,
        name: "D",
        chg24: null,
        mkt: 800,
        minp: 700,
        qty: 3,
        n: 1,
        sold_per_day: 0.5,
      }),
    ];
    client.houseHistoryOverride = historyPayload(14, {
      801: filled(14, 1000),
      802: filled(14, 2000),
      803: filled(14, 500),
      804: filled(14, 800),
    });
    const deps = makeDeps(client);
    const res = await marketSummaryTool.handler(deps, { ...FULL_MARKET, limit: 2 });
    expect(res.item_count).toBe(4);
    expect(res.listing_count).toBe(15);
    expect(res.listed_units).toBe(27);
    const risers = res.risers as Array<Record<string, unknown>>;
    expect(risers.map((r) => [r.id, r.change_24_percent])).toEqual([
      [801, 50],
      [803, 10],
    ]);
    const fallers = res.fallers as Array<Record<string, unknown>>;
    expect(fallers.map((r) => [r.id, r.change_24_percent])).toEqual([[802, -30]]);
    const traded = res.most_traded as Array<Record<string, unknown>>;
    expect(traded.map((r) => [r.id, r.traded_value])).toEqual([
      [803, 5000],
      [801, 2000],
    ]);
    expect((res.skipped as Record<string, number>).thin_sold_per_day).toBe(1);
    expect(res.truncated).toBe(false);
    expect(res.risers_page).toMatchObject({ total: 2, returned: 2, has_more: false });

    const paged = await marketSummaryTool.handler(deps, { ...FULL_MARKET, limit: 1, offset: 1 });
    expect((paged.risers as Array<Record<string, unknown>>).map((r) => r.id)).toEqual([803]);
    // Uniform paging: next_offset is identical across sections while any section has more.
    expect(paged.risers_page).toMatchObject({
      total: 2,
      returned: 1,
      has_more: false,
      next_offset: 2,
    });
    expect(paged.next_offset).toBe(2);
    expect(paged.most_traded_page).toMatchObject({
      total: 3,
      returned: 1,
      has_more: true,
      next_offset: 2,
    });
    expect(JSON.stringify(paged).length).toBeLessThanOrEqual(60_000);
  });
});

describe("trends uniform paging (M1) and zero change (M2)", () => {
  test("M1: walking pages with long names yields each row exactly once, one identical next_offset", async () => {
    const client = new FakeUpstream();
    const rows: unknown[][] = [];
    const items: Record<number, DayValue[]> = {};
    const riserIds: number[] = [];
    const fallerIds: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const riserId = 1000 + i;
      const fallerId = 2000 + i;
      riserIds.push(riserId);
      fallerIds.push(fallerId);
      const longName = `LongItem${i}-${"x".repeat(1500)}`;
      rows.push(
        itemRow({
          id: riserId,
          name: longName,
          mkt: 200,
          minp: 190,
          med: 200,
          qty: 10,
          sold_per_day: 2,
        }),
      );
      rows.push(
        itemRow({
          id: fallerId,
          name: longName,
          mkt: 100,
          minp: 90,
          med: 100,
          qty: 10,
          sold_per_day: 2,
        }),
      );
      items[riserId] = [100, 100, 100, 150, 200, 200, 200].map((mkt) => [mkt, mkt, mkt, 5]);
      items[fallerId] = [200, 200, 200, 150, 100, 100, 100].map((mkt) => [mkt, mkt, mkt, 5]);
    }
    client.itemRows = rows;
    client.houseHistoryOverride = historyPayload(7, items);
    const deps = makeDeps(client);

    const seenRisers: number[] = [];
    const seenFallers: number[] = [];
    let offset: number | null = 0;
    let guard = 0;
    while (offset !== null && guard < 20) {
      guard += 1;
      const res = await trendsTool.handler(deps, { ...FULL_MARKET, limit: 50, offset });
      expect(JSON.stringify(res).length).toBeLessThanOrEqual(60_000);
      const risersPage = res.risers_page as Record<string, unknown>;
      const fallersPage = res.fallers_page as Record<string, unknown>;
      expect(risersPage.next_offset).toBe(fallersPage.next_offset);
      expect(res.next_offset).toBe(risersPage.next_offset);
      for (const row of res.risers as Array<Record<string, unknown>>)
        seenRisers.push(row.id as number);
      for (const row of res.fallers as Array<Record<string, unknown>>)
        seenFallers.push(row.id as number);
      offset = risersPage.next_offset as number | null;
    }
    expect(seenRisers).toEqual(riserIds);
    expect(seenFallers).toEqual(fallerIds);
    expect(new Set(seenRisers).size).toBe(riserIds.length);
    expect(new Set(seenFallers).size).toBe(fallerIds.length);
  });

  test("M2: a change rounding to 0.00% is unchanged, not a riser/faller", async () => {
    const client = new FakeUpstream();
    client.itemRows = [
      itemRow({
        id: 705,
        name: "Flat",
        mkt: 10000,
        minp: 9900,
        med: 10000,
        qty: 10,
        sold_per_day: 2,
      }),
    ];
    client.houseHistoryOverride = historyPayload(7, {
      705: [10000, 10000, 10000, 10000, 10000.4, 10000.4, 10000.4].map(
        (mkt) => [10000, mkt, mkt, 5] as DayValue,
      ),
    });
    const deps = makeDeps(client);
    const res = await trendsTool.handler(deps, { ...FULL_MARKET });
    expect(res.risers).toEqual([]);
    expect(res.fallers).toEqual([]);
    expect(res.risers_page).toMatchObject({ total: 0 });
    expect(res.fallers_page).toMatchObject({ total: 0 });
  });
});
