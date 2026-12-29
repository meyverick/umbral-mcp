import { describe, expect, test } from "bun:test";
import { UmbralError } from "../src/errors.ts";
import {
  ATTRIBUTION,
  buildPagedResult,
  buildResultMeta,
  encodeResult,
  formatCopper,
  freshness,
  itemUrl,
  MAX_PAYLOAD_CHARS,
  moneyFields,
  moneyText,
  normalizeLimit,
  type PageInfo,
  paginateRows,
  STALE_AFTER_MS,
} from "../src/format.ts";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseCopperText(text: string): number {
  const match = /^(?:(\d+)g )?(?:(\d+)s )?(\d+)c$/.exec(text);
  if (!match) throw new Error(`unparseable copper text: ${text}`);
  return Number(match[1] ?? 0) * 10000 + Number(match[2] ?? 0) * 100 + Number(match[3]);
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

describe("money formatting", () => {
  test("formats known copper values exactly", () => {
    expect(formatCopper(123456)).toBe("12g 34s 56c");
    expect(formatCopper(0)).toBe("0c");
    expect(formatCopper(5)).toBe("5c");
    expect(formatCopper(99)).toBe("99c");
    expect(formatCopper(100)).toBe("1s 0c");
    expect(formatCopper(10000)).toBe("1g 0s 0c");
    expect(formatCopper(10001)).toBe("1g 0s 1c");
    expect(formatCopper(99999999)).toBe("9999g 99s 99c");
  });

  test("money text round-trips to the same copper (property)", () => {
    const random = mulberry32(20261229);
    for (let i = 0; i < 600; i += 1) {
      const copper = Math.floor(random() * 2_000_000_000);
      expect(parseCopperText(formatCopper(copper))).toBe(copper);
    }
    for (const copper of [0, 1, 99, 100, 101, 9999, 10000, 123456789]) {
      expect(parseCopperText(formatCopper(copper))).toBe(copper);
    }
  });

  test("rejects negative, fractional and unsafe amounts", () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(catchUmbral(() => formatCopper(bad)).code).toBe("validation");
    }
  });

  test("unknown prices stay null, never a faked zero price", () => {
    expect(moneyText(null)).toBeNull();
    expect(moneyText(undefined)).toBeNull();
    expect(moneyFields("market_value", null)).toEqual({
      market_value: null,
      market_value_text: null,
    });
    expect(moneyFields("market_value", 123456)).toEqual({
      market_value: 123456,
      market_value_text: "12g 34s 56c",
    });
  });
});

describe("attribution, item link and freshness", () => {
  test("credit is the canonical visible Umbral link", () => {
    expect(ATTRIBUTION).toEqual({
      text: "Data by Umbral Market",
      url: "https://umbralmarket.com/forever",
      html: '<a href="https://umbralmarket.com/forever">Data by Umbral Market</a>',
    });
    expect(itemUrl(12360)).toBe("https://umbralmarket.com/forever/item/12360");
    expect(catchUmbral(() => itemUrl(0)).code).toBe("validation");
  });

  test("stale flips strictly after three hours from publish time", () => {
    const published = 1_700_000_000;
    const atPublish = freshness(published, published * 1000);
    expect(atPublish).toEqual({
      published_at: new Date(published * 1000).toISOString(),
      published_at_unix: published,
      age_seconds: 0,
      stale: false,
    });
    expect(freshness(published, published * 1000 + STALE_AFTER_MS).stale).toBe(false);
    expect(freshness(published, published * 1000 + STALE_AFTER_MS + 1000).stale).toBe(true);
  });

  test("unknown publish time is reported as unknown, not invented", () => {
    expect(freshness(undefined, 123)).toEqual({
      published_at: null,
      published_at_unix: null,
      age_seconds: null,
      stale: true,
    });
    expect(freshness(null, 123).published_at).toBeNull();
  });

  test("result meta carries attribution, scoped market and freshness", () => {
    const meta = buildResultMeta({
      market: { region: "eu", realm: "normal", faction: "neutral", house_id: 13, set: "B" },
      publishedAtUnixSec: 1_700_000_000,
      nowMs: 1_700_000_000_000 + STALE_AFTER_MS + 5_000,
    });
    expect(meta.attribution).toEqual(ATTRIBUTION);
    expect(meta.market).toEqual({
      region: "eu",
      realm: "normal",
      faction: "neutral",
      house_id: 13,
      set: "B",
    });
    expect(meta.stale).toBe(true);
    expect(meta.published_at_unix).toBe(1_700_000_000);
  });
});

describe("paging limits", () => {
  test("default and maximum limits, validation past the maximum", () => {
    expect(normalizeLimit(undefined)).toBe(20);
    expect(normalizeLimit(1)).toBe(1);
    expect(normalizeLimit(200)).toBe(200);
    const err = catchUmbral(() => normalizeLimit(10000));
    expect(err.code).toBe("validation");
    expect(err.message).toContain("200");
    expect(catchUmbral(() => normalizeLimit(0)).code).toBe("validation");
    expect(catchUmbral(() => normalizeLimit(2.5)).code).toBe("validation");
    expect(catchUmbral(() => normalizeLimit("50")).code).toBe("validation");
  });

  test("pages cover an unchanged dataset exactly once (property)", () => {
    const random = mulberry32(42);
    for (let trial = 0; trial < 40; trial += 1) {
      const total = Math.floor(random() * 500);
      const limit = 1 + Math.floor(random() * 200);
      const rows = Array.from({ length: total }, (_, i) => i);
      const seen: number[] = [];
      let offset = 0;
      for (let guard = 0; guard < total + 2; guard += 1) {
        const { pageRows, page } = paginateRows(rows, { limit, offset });
        expect(page.total).toBe(total);
        expect(page.limit).toBe(limit);
        expect(page.offset).toBe(offset);
        expect(page.returned).toBe(pageRows.length);
        expect(page.has_more).toBe(offset + pageRows.length < total);
        expect(page.next_offset).toBe(page.has_more ? offset + pageRows.length : null);
        seen.push(...pageRows);
        if (!page.has_more) break;
        offset = page.next_offset as number;
      }
      expect(seen).toEqual(rows);
    }
  });

  test("an offset past the end is an honest empty page", () => {
    const { pageRows, page } = paginateRows([1, 2, 3], { offset: 99, limit: 20 });
    expect(pageRows).toEqual([]);
    expect(page.has_more).toBe(false);
    expect(page.next_offset).toBeNull();
    expect(page.total).toBe(3);
  });
});

describe("60,000 character payload cap", () => {
  test("trims rows to the largest prefix whose encoded JSON fits", () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({
      id: i,
      name: `Row ${i} ${"x".repeat(400)}`,
    }));
    const result = buildPagedResult(rows, {
      limit: 200,
      make: (pageRows, page) => ({
        ...buildResultMeta({ publishedAtUnixSec: 1_700_000_000, nowMs: 1_700_000_000_000 }),
        rows: pageRows,
        page,
      }),
    });
    const encoded = JSON.stringify(result);
    expect(encoded.length).toBeLessThanOrEqual(MAX_PAYLOAD_CHARS);
    const page = result.page as PageInfo;
    expect(page.truncated).toBe(true);
    expect(page.returned).toBeGreaterThan(0);
    expect(page.next_offset).toBe(page.returned);
    expect((result.rows as unknown[]).length).toBe(page.returned);
  });

  test("respects JSON escaping and metadata at an exact small boundary", () => {
    // Quotes, backslashes, newlines and control characters expand in
    // JSON; a naive length estimate would overflow the cap.
    const nasty = '"\\\n\té🎲';
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: i, name: nasty.repeat(6) + i }));
    const maxChars = 420;
    const make = (pageRows: readonly { id: number; name: string }[], page: PageInfo) => ({
      attribution: ATTRIBUTION,
      rows: pageRows,
      page,
    });
    const result = buildPagedResult(rows, { limit: 60, maxChars, make });
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(maxChars);
    const page = result.page as PageInfo;
    expect(page.truncated).toBe(true);
    // Maximality: one more row (with the same truncated flag the builder
    // would use) must exceed the cap.
    const candidate = make(rows.slice(0, page.returned + 1), {
      ...page,
      returned: page.returned + 1,
      truncated: true,
    });
    expect(JSON.stringify(candidate).length).toBeGreaterThan(maxChars);
  });

  test("an individually unreturnable first row errors instead of stranding the offset", () => {
    const rows = ["x".repeat(60_000), "small"];
    const err = catchUmbral(() =>
      buildPagedResult(rows, {
        limit: 20,
        make: (pageRows, page) => ({ rows: pageRows, page }),
      }),
    );
    expect(err.code).toBe("validation");
    expect(err.message).toContain("first row at offset 0");
    expect(err.message.length).toBeLessThan(400);

    const errAtOffset = catchUmbral(() =>
      buildPagedResult(["small", "x".repeat(60_000)], {
        limit: 20,
        offset: 1,
        make: (pageRows, page) => ({ rows: pageRows, page }),
      }),
    );
    expect(errAtOffset.code).toBe("validation");
    expect(errAtOffset.message).toContain("first row at offset 1");
  });

  test("throws instead of returning oversized bare metadata", () => {
    const err = catchUmbral(() =>
      buildPagedResult([{ id: 1 }], {
        maxChars: 40,
        make: (pageRows, page) => ({ blob: "y".repeat(100), rows: pageRows, page }),
      }),
    );
    expect(err.code).toBe("validation");
    expect(err.message).toContain("metadata alone");
  });

  test("encodeResult enforces the cap on whole payloads", () => {
    expect(encodeResult({ ok: true }).length).toBeLessThanOrEqual(MAX_PAYLOAD_CHARS);
    const err = catchUmbral(() => encodeResult({ blob: "z".repeat(MAX_PAYLOAD_CHARS) }));
    expect(err.code).toBe("validation");
  });
});
