import { expect } from "bun:test";

import { parseConfig } from "../src/config.ts";
import { UmbralError } from "../src/errors.ts";
import { SnapshotStore } from "../src/store.ts";
import type { ToolDeps } from "../src/tools/shared.ts";
import type { QueryParams, UpstreamLike } from "../src/upstream.ts";
import {
  houseHistoryPayload,
  housesPayload,
  itemRow,
  itemsPayload,
  recipesPayload,
} from "./fixtures.ts";

export const BASE = 1_700_000_000;
export const NOW = BASE * 1000;
export type AnyRecord = Record<string, unknown>;

export function rowsOf(res: AnyRecord): Array<Record<string, unknown>> {
  return res.rows as Array<Record<string, unknown>>;
}
export function pageOf(res: AnyRecord): Record<string, unknown> {
  return res.page as Record<string, unknown>;
}
export async function errorOf(promise: Promise<unknown>): Promise<UmbralError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(UmbralError);
    return err as UmbralError;
  }
  throw new Error("expected rejection");
}
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class FakeUpstream implements UpstreamLike {
  readonly calls: string[] = [];
  housesUpdated = BASE;
  setBUpdated: number | undefined;
  itemsUpdated: number | undefined;
  historyUpdated: number | undefined;
  itemRows: unknown[][] = [itemRow()];
  recipesOverride: unknown[] | undefined;
  houseHistoryOverride: Record<string, unknown> | undefined;
  itemRowsBySetFaction: Record<string, unknown[][]> | undefined;
  itemRowsByRegion: Record<string, unknown[][]> | undefined;
  historyByHouse: Record<number, Record<string, unknown>> | undefined;
  searchItems: Array<{ id: number; name: string; q: number }> = [
    { id: 12360, name: "Arcanite Bar", q: 3 },
    { id: 12809, name: "Thorium Bar", q: 3 },
    { id: 12810, name: "Thorium Ore", q: 1 },
  ];
  itemTsm: unknown = null;
  itemPricesOverride: unknown[] | undefined;
  itemPriceTs = BASE;
  tooltipPriceMin: number | null = 400000;
  itemHistoryPoints: unknown[][] = [
    [BASE, 400000, 420000, 410000, 12],
    [BASE + 3600, 410000, 430000, 420000, 10],
  ];

  exact(key: string): number {
    return this.calls.filter((call) => call === key).length;
  }

  async getJson(path: string, query?: QueryParams): Promise<unknown> {
    const qs = Object.entries(query ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join("&");
    this.calls.push(qs ? `${path}?${qs}` : path);

    if (path === "/api/forever/v1/houses") {
      const payload = housesPayload(this.housesUpdated);
      if (this.setBUpdated !== undefined) {
        const sets = payload.sets as Array<Record<string, unknown>>;
        const setB = sets.find((entry) => entry.set === "B");
        if (setB) setB.updated = this.setBUpdated;
      }
      return payload;
    }
    if (path === "/api/forever/v1/items") {
      const key = `${String(query?.set ?? "")}:${String(query?.faction ?? "")}`;
      const regionKey = String(query?.region ?? "");
      return itemsPayload(
        this.itemRowsByRegion?.[regionKey] ?? this.itemRowsBySetFaction?.[key] ?? this.itemRows,
        this.itemsUpdated,
      );
    }
    if (path === "/api/forever/v1/history") {
      const house = Number(query?.house ?? 0);
      return (
        this.historyByHouse?.[house] ??
        this.houseHistoryOverride ??
        houseHistoryPayload(this.historyUpdated)
      );
    }
    if (/^\/api\/forever\/v1\/history\/\d+$/.test(path)) {
      const period = String(query?.period ?? "7d");
      return {
        fields: ["ts", "minp", "mkt", "med", "qty"],
        points: this.itemHistoryPoints,
        res: period === "24h" || period === "7d" ? "1h" : "1d",
      };
    }
    if (path === "/api/forever/v1/recipes") {
      const payload = recipesPayload();
      if (this.recipesOverride !== undefined) payload.recipes = this.recipesOverride;
      return payload;
    }
    if (path === "/api/forever/v1/search") {
      const q = String(query?.q ?? "").toLowerCase();
      const limit = Number(query?.limit ?? 20);
      const items = this.searchItems
        .filter((item) => item.name.toLowerCase().includes(q) || String(item.id) === q)
        .slice(0, limit);
      return { q: String(query?.q ?? ""), items };
    }
    if (path.endsWith("/tooltip")) {
      return {
        name: "Arcanite Bar",
        q: 3,
        icon: "inv_ingot_08",
        // Real shapes: plain {t,c?}, {k:"hr"} with no t, {k:"desc",t},
        // {k:"money",t,m} with integer copper in the undocumented `m`.
        lines: [
          { t: "Arcanite Bar", c: "#ffd100" },
          { k: "hr" },
          { k: "desc", t: "A solid bar of arcanite." },
          { k: "money", t: "Sell Price:", m: 5000 },
        ],
        notes: ["synthetic fixture"],
        price:
          this.tooltipPriceMin === null
            ? null
            : {
                minp: this.tooltipPriceMin,
                mkt: this.tooltipPriceMin + 20000,
                qty: 12,
                ts: this.itemPriceTs,
              },
      };
    }
    if (path.startsWith("/api/forever/v1/item/")) {
      const id = Number(path.split("/")[5]);
      return {
        item: {
          id,
          name: "Arcanite Bar",
          q: 3,
          ilvl: 50,
          req: 50,
          cls: 7,
          sub: 10,
          inv: "Bag",
          icon: "inv_ingot_08",
        },
        prices: this.itemPricesOverride ?? [
          {
            set: "B",
            label: "PvE",
            faction: "alliance",
            house: 11,
            bkey: "",
            sfx: "",
            ts: this.itemPriceTs,
            scanned: this.itemPriceTs + 60,
            minp: 400000,
            mkt: 420000,
            med: 410000,
            qty: 12,
            n: 3,
          },
          {
            set: "B",
            label: "PvE",
            faction: "horde",
            house: 12,
            bkey: "bonus-1",
            sfx: "of the Bear",
            ts: this.itemPriceTs,
            minp: 123456,
            mkt: null,
            med: 410000,
            qty: 2,
            n: 1,
          },
        ],
        tsm: this.itemTsm,
      };
    }
    throw new Error(`unexpected path ${path}`);
  }
}

export function makeDeps(
  client: FakeUpstream,
  env: Record<string, string | undefined> = {},
  nowMs = NOW,
): ToolDeps {
  const parsed = parseConfig([], env);
  if (parsed.kind !== "ok") throw new Error("fixture config must parse as ok");
  const store = new SnapshotStore({ client, now: () => nowMs });
  return { config: parsed.config, store, client, now: () => nowMs };
}

export const FULL_MARKET = { region: "eu", realm: "pve", faction: "alliance" } as const;
