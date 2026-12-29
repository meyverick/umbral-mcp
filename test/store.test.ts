import { describe, expect, test } from "bun:test";

import { UmbralError } from "../src/errors.ts";
import { HOUSES_CHECK_INTERVAL_MS, RECIPES_TTL_MS, SnapshotStore } from "../src/store.ts";
import type { SelectedMarket } from "../src/types.ts";
import type { QueryParams, UpstreamLike } from "../src/upstream.ts";
import {
  houseHistoryPayload,
  housesPayload,
  itemRow,
  itemsPayload,
  recipesPayload,
} from "./fixtures.ts";

// ---------------------------------------------------------------------------
// Snapshot store with a counting fake client and a mutable clock.

class FakeClient implements UpstreamLike {
  readonly calls: string[] = [];
  housesUpdated = 1_700_000_000;
  housesFailing = false;
  itemsFailuresLeft = 0;
  itemGeneration = 0;
  itemsUpdatedUnixSec: number | undefined;
  historyUpdatedUnixSec: number | undefined;
  setBUpdatedUnixSec: number | undefined;
  tooltipGeneration = 0;
  itemHistoryGeneration = 0;

  private key(path: string, query?: QueryParams): string {
    const qs = Object.entries(query ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join("&");
    return qs ? `${path}?${qs}` : path;
  }

  async getJson(path: string, query?: QueryParams): Promise<unknown> {
    const key = this.key(path, query);
    this.calls.push(key);
    if (path === "/api/forever/v1/houses") {
      if (this.housesFailing) throw new UmbralError("upstream", "houses boom");
      const payload = housesPayload(this.housesUpdated);
      if (this.setBUpdatedUnixSec !== undefined) {
        const sets = payload.sets as Array<Record<string, unknown>>;
        const setB = sets.find((entry) => entry.set === "B");
        if (setB) setB.updated = this.setBUpdatedUnixSec;
      }
      return payload;
    }
    if (path === "/api/forever/v1/items") {
      if (this.itemsFailuresLeft > 0) {
        this.itemsFailuresLeft -= 1;
        throw new UmbralError("upstream", "items boom");
      }
      this.itemGeneration += 1;
      return itemsPayload(
        [itemRow({ name: `Generation ${this.itemGeneration}` })],
        this.itemsUpdatedUnixSec,
      );
    }
    if (path === "/api/forever/v1/history") return houseHistoryPayload(this.historyUpdatedUnixSec);
    if (path === "/api/forever/v1/recipes") return recipesPayload();
    if (path.endsWith("/tooltip")) {
      this.tooltipGeneration += 1;
      return {
        name: "Arcanite Bar",
        q: 3,
        lines: [{ t: "Arcanite Bar" }],
        notes: [],
        price: {
          minp: this.tooltipGeneration * 1000,
          mkt: this.tooltipGeneration * 1000,
          qty: 1,
          ts: this.housesUpdated,
        },
      };
    }
    if (/^\/api\/forever\/v1\/history\/\d+$/.test(path)) {
      this.itemHistoryGeneration += 1;
      return {
        fields: ["ts", "minp", "mkt", "med", "qty"],
        points: [
          [
            1_700_000_000,
            this.itemHistoryGeneration * 1000,
            this.itemHistoryGeneration * 1000,
            1,
            1,
          ],
        ],
        res: "1h",
      };
    }
    if (path.startsWith("/api/forever/v1/item/")) {
      return {
        item: { id: 12360, name: "Arcanite Bar", q: 3, ilvl: 50, req: 50, cls: 7, sub: 10 },
        prices: [],
        tsm: null,
      };
    }
    throw new Error(`unexpected path ${path}`);
  }

  count(prefix: string): number {
    return this.calls.filter((call) => call.startsWith(prefix)).length;
  }
}

const MARKET_B_ALLIANCE: SelectedMarket = {
  region: "eu",
  realm: "normal",
  faction: "alliance",
  houseId: 11,
  set: "B",
  label: "PvE",
  publishedAtUnixSec: 1_700_000_000,
};

function makeStore(client: UpstreamLike, startMs = 1_800_000_000_000) {
  let now = startMs;
  const store = new SnapshotStore({ client, now: () => now });
  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

/** Client whose first /items answer can be released late, after a republication. */
class LateItemsClient implements UpstreamLike {
  housesUpdated = 1_700_000_000;
  itemsCalls = 0;
  releaseFirstItems: (() => void) | undefined;

  async getJson(path: string): Promise<unknown> {
    if (path === "/api/forever/v1/houses") return housesPayload(this.housesUpdated);
    if (path === "/api/forever/v1/items") {
      this.itemsCalls += 1;
      if (this.itemsCalls === 1) {
        return new Promise<unknown>((resolve) => {
          this.releaseFirstItems = () =>
            resolve(itemsPayload([itemRow({ name: "Generation 1 (stale)" })]));
        });
      }
      return itemsPayload([itemRow({ name: "Generation 2" })]);
    }
    throw new Error(`unexpected path ${path}`);
  }
}

describe("SnapshotStore", () => {
  test("lists one download until publication, then checks at most every 5 minutes", async () => {
    const client = new FakeClient();
    const { store, advance } = makeStore(client);

    const first = await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(first.items.rows[0]?.name).toBe("Generation 1");
    expect(first.publishedAtUnixSec).toBe(1_700_000_000);
    expect(client.count("/api/forever/v1/items")).toBe(1);
    expect(client.count("/api/forever/v1/houses")).toBe(1);

    advance(60_000);
    await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(client.count("/api/forever/v1/houses")).toBe(1);
    expect(client.count("/api/forever/v1/items")).toBe(1);

    advance(HOUSES_CHECK_INTERVAL_MS);
    const rechecked = await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(rechecked.items.rows[0]?.name).toBe("Generation 1");
    expect(client.count("/api/forever/v1/houses")).toBe(2);
    expect(client.count("/api/forever/v1/items")).toBe(1);

    client.housesUpdated += 3600;
    advance(HOUSES_CHECK_INTERVAL_MS);
    const republished = await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(republished.items.rows[0]?.name).toBe("Generation 2");
    expect(client.count("/api/forever/v1/items")).toBe(2);
  });

  test("simultaneous listings and history merge with distinct publish times", async () => {
    const client = new FakeClient();
    client.itemsUpdatedUnixSec = 1_700_000_001;
    client.historyUpdatedUnixSec = 1_700_000_002;
    const { store, advance } = makeStore(client);

    const [itemsView, historyView] = await Promise.all([
      store.getHouseItems(MARKET_B_ALLIANCE),
      store.getHouseHistory(MARKET_B_ALLIANCE),
    ]);
    expect(itemsView.publishedAtUnixSec).toBe(1_700_000_001);
    expect(historyView.publishedAtUnixSec).toBe(1_700_000_002);
    expect(itemsView.publicationTokenUnixSec).toBe(1_700_000_000);
    expect(historyView.publicationTokenUnixSec).toBe(1_700_000_000);
    expect(client.count("/api/forever/v1/houses")).toBe(1);
    expect(client.count("/api/forever/v1/items")).toBe(1);
    expect(client.count("/api/forever/v1/history")).toBe(1);
    expect(store.stats().house_snapshots).toBe(1);

    advance(60_000);
    await store.getHouseItems(MARKET_B_ALLIANCE);
    await store.getHouseHistory(MARKET_B_ALLIANCE);
    expect(client.count("/api/forever/v1/items")).toBe(1);
    expect(client.count("/api/forever/v1/history")).toBe(1);
    expect(client.count("/api/forever/v1/houses")).toBe(1);
  });

  test("only the republished set refreshes; unchanged houses keep their hit", async () => {
    const client = new FakeClient();
    const { store, advance } = makeStore(client);
    const marketA: SelectedMarket = {
      region: "eu",
      realm: "pvp",
      faction: "alliance",
      houseId: 1,
      set: "A",
      label: "PvP",
    };
    await store.getHouseItems(MARKET_B_ALLIANCE);
    await store.getHouseItems(marketA);
    expect(client.count("/api/forever/v1/items")).toBe(2);

    advance(HOUSES_CHECK_INTERVAL_MS + 1000);
    client.setBUpdatedUnixSec = 1_700_000_000 + 3600;
    const aAgain = await store.getHouseItems(marketA);
    expect(aAgain.items.rows[0]?.name).toBe("Generation 2");
    expect(client.count("/api/forever/v1/items")).toBe(2);

    client.itemsUpdatedUnixSec = 1_700_000_000 + 3600;
    const bAgain = await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(bAgain.items.rows[0]?.name).toBe("Generation 3");
    expect(bAgain.publishedAtUnixSec).toBe(1_700_000_000 + 3600);
    expect(client.count("/api/forever/v1/items")).toBe(3);
    expect(store.stats().house_snapshots).toBe(2);

    const aThird = await store.getHouseItems(marketA);
    expect(aThird.items.rows[0]?.name).toBe("Generation 2");
    expect(client.count("/api/forever/v1/items")).toBe(3);
  });

  test("a late stale-generation listings write never replaces the newer entry", async () => {
    const client = new LateItemsClient();
    const { store, advance } = makeStore(client);
    const firstPromise = store.getHouseItems(MARKET_B_ALLIANCE);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.itemsCalls).toBe(1);
    expect(client.releaseFirstItems).toBeDefined();

    advance(HOUSES_CHECK_INTERVAL_MS + 1);
    client.housesUpdated = 1_700_000_000 + 3600;
    const second = await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(second.items.rows[0]?.name).toBe("Generation 2");
    expect(client.itemsCalls).toBe(2);

    client.releaseFirstItems?.();
    const first = await firstPromise;
    expect(first.items.rows[0]?.name).toBe("Generation 2");
    const again = await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(again.items.rows[0]?.name).toBe("Generation 2");
    expect(client.itemsCalls).toBe(2);
  });

  test("a failed houses refresh fails the call instead of serving stale data as fresh", async () => {
    const client = new FakeClient();
    const { store, advance } = makeStore(client);
    await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(client.count("/api/forever/v1/houses")).toBe(1);

    client.housesUpdated += 3600;
    advance(HOUSES_CHECK_INTERVAL_MS + 1);
    client.housesFailing = true;

    // Two concurrent calls coalesce into one logical failed check.
    const settled = await Promise.allSettled([
      store.getHouseItems(MARKET_B_ALLIANCE),
      store.getHouseItems(MARKET_B_ALLIANCE),
    ]);
    for (const outcome of settled) {
      expect(outcome.status).toBe("rejected");
      if (outcome.status === "rejected") {
        expect(outcome.reason).toBeInstanceOf(UmbralError);
        expect((outcome.reason as UmbralError).code).toBe("upstream");
      }
    }
    expect(client.count("/api/forever/v1/houses")).toBe(2);
    expect(client.count("/api/forever/v1/items")).toBe(1);

    // The failure is retained for the check interval: no new logical
    // request, and the older snapshot is not served as fresh.
    let caught: unknown;
    try {
      await store.getHouseItems(MARKET_B_ALLIANCE);
    } catch (err) {
      caught = err;
    }
    expect((caught as UmbralError).code).toBe("upstream");
    expect(client.count("/api/forever/v1/houses")).toBe(2);

    // After the interval a fresh check can recover.
    client.housesFailing = false;
    advance(HOUSES_CHECK_INTERVAL_MS + 1);
    const recovered = await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(recovered.items.rows[0]?.name).toBe("Generation 2");
    expect(client.count("/api/forever/v1/houses")).toBe(3);
    expect(client.count("/api/forever/v1/items")).toBe(2);
  });

  test("a failed items fetch after republication is retried on the next call", async () => {
    const client = new FakeClient();
    const { store, advance } = makeStore(client);
    await store.getHouseItems(MARKET_B_ALLIANCE);

    client.housesUpdated += 3600;
    advance(HOUSES_CHECK_INTERVAL_MS + 1);
    client.itemsFailuresLeft = 1;
    let caught: unknown;
    try {
      await store.getHouseItems(MARKET_B_ALLIANCE);
    } catch (err) {
      caught = err;
    }
    expect((caught as UmbralError).code).toBe("upstream");

    const recovered = await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(recovered.items.rows[0]?.name).toBe("Generation 2");
  });

  test("recipes are reused for 24 hours from fetch time", async () => {
    const client = new FakeClient();
    const { store, advance } = makeStore(client);
    const first = await store.getRecipes();
    expect(first.recipes.recipes).toHaveLength(3);
    advance(RECIPES_TTL_MS - 1);
    await store.getRecipes();
    expect(client.count("/api/forever/v1/recipes")).toBe(1);
    advance(1);
    await store.getRecipes();
    expect(client.count("/api/forever/v1/recipes")).toBe(2);
  });

  test("house history follows the same publish check and holds at most 4 houses", async () => {
    const client = new FakeClient();
    const { store, advance } = makeStore(client);

    const history = await store.getHouseHistory(MARKET_B_ALLIANCE);
    expect(history.history.byItemId.get(12360)?.[1]).toBeNull();
    advance(60_000);
    await store.getHouseHistory(MARKET_B_ALLIANCE);
    expect(client.count("/api/forever/v1/history")).toBe(1);
    expect(store.stats().house_snapshots).toBe(1);

    const extraMarkets: SelectedMarket[] = [
      { ...MARKET_B_ALLIANCE, faction: "horde", houseId: 12 },
      { ...MARKET_B_ALLIANCE, faction: "neutral", houseId: 13 },
      { region: "eu", realm: "pvp", faction: "alliance", houseId: 1, set: "A", label: "PvP" },
      { region: "eu", realm: "rp", faction: "alliance", houseId: 31, set: "D", label: "Roleplay" },
    ];
    for (const market of extraMarkets) {
      await store.getHouseItems(market);
    }
    expect(store.stats().house_snapshots).toBe(4);

    const itemsBefore = client.count("/api/forever/v1/items");
    await store.getHouseItems(MARKET_B_ALLIANCE);
    expect(client.count("/api/forever/v1/items")).toBe(itemsBefore + 1);
    expect(store.stats().house_snapshots).toBe(4);
  });

  test("per-item answers are scoped to the publish time", async () => {
    const client = new FakeClient();
    const { store, advance } = makeStore(client);
    await store.getItem("eu", 12360);
    await store.getItem("eu", 12360);
    expect(client.count("/api/forever/v1/item/12360")).toBe(1);

    client.housesUpdated += 3600;
    advance(HOUSES_CHECK_INTERVAL_MS + 1);
    await store.getItem("eu", 12360);
    expect(client.count("/api/forever/v1/item/12360")).toBe(2);
    expect(store.stats().item_scoped_entries).toBe(1);
  });

  test("per-item history/tooltip follow their set token; the regional item follows every set", async () => {
    const client = new FakeClient();
    const { store, advance } = makeStore(client);
    const marketA: SelectedMarket = {
      region: "eu",
      realm: "pvp",
      faction: "alliance",
      houseId: 1,
      set: "A",
      label: "PvP",
    };
    const exact = (key: string): number => client.calls.filter((call) => call === key).length;
    const histB = "/api/forever/v1/history/12360?region=eu&house=11&period=7d";
    const histA = "/api/forever/v1/history/12360?region=eu&house=1&period=7d";
    const tipB = "/api/forever/v1/item/12360/tooltip?region=eu&house=11";
    const tipA = "/api/forever/v1/item/12360/tooltip?region=eu&house=1";
    const regional = "/api/forever/v1/item/12360?region=eu";

    expect(
      (await store.getItemHistory(MARKET_B_ALLIANCE, 12360, "7d")).points[0]?.minPriceCopper,
    ).toBe(1000);
    expect((await store.getTooltip(MARKET_B_ALLIANCE, 12360)).price?.minPriceCopper).toBe(1000);
    expect((await store.getItemHistory(marketA, 12360, "7d")).points[0]?.minPriceCopper).toBe(2000);
    expect((await store.getTooltip(marketA, 12360)).price?.minPriceCopper).toBe(2000);
    await store.getItem("eu", 12360);
    expect(exact(histB)).toBe(1);
    expect(exact(histA)).toBe(1);
    expect(exact(tipB)).toBe(1);
    expect(exact(tipA)).toBe(1);
    expect(exact(regional)).toBe(1);

    // Set B republishes after the check interval; the regional time is unchanged.
    advance(HOUSES_CHECK_INTERVAL_MS + 1000);
    client.setBUpdatedUnixSec = 1_700_000_000 + 3600;

    expect(
      (await store.getItemHistory(MARKET_B_ALLIANCE, 12360, "7d")).points[0]?.minPriceCopper,
    ).toBe(3000);
    expect((await store.getTooltip(MARKET_B_ALLIANCE, 12360)).price?.minPriceCopper).toBe(3000);
    expect(exact(histB)).toBe(2);
    expect(exact(tipB)).toBe(2);

    // Set A entries are untouched by B's republication.
    expect((await store.getItemHistory(marketA, 12360, "7d")).points[0]?.minPriceCopper).toBe(2000);
    expect((await store.getTooltip(marketA, 12360)).price?.minPriceCopper).toBe(2000);
    expect(exact(histA)).toBe(1);
    expect(exact(tipA)).toBe(1);

    // The region-wide item spans every house, so B's republication refreshes it.
    await store.getItem("eu", 12360);
    expect(exact(regional)).toBe(2);
    expect(store.stats().item_scoped_entries).toBe(5);
  });

  test("per-item entries are bounded", async () => {
    const client = new FakeClient();
    const { store } = makeStore(client);
    for (let id = 1; id <= 520; id += 1) {
      await store.getItem("eu", id);
    }
    expect(store.stats().item_scoped_entries).toBeLessThanOrEqual(512);
    const before = client.count("/api/forever/v1/item/1");
    await store.getItem("eu", 1);
    expect(client.count("/api/forever/v1/item/1")).toBe(before + 1);
  });

  test("rejects a market whose house id no longer matches /houses", async () => {
    const client = new FakeClient();
    const { store } = makeStore(client);
    let caught: unknown;
    try {
      await store.getHouseItems({ ...MARKET_B_ALLIANCE, houseId: 999 });
    } catch (err) {
      caught = err;
    }
    expect((caught as UmbralError).code).toBe("upstream");
    expect(client.count("/api/forever/v1/items")).toBe(0);
  });
});
