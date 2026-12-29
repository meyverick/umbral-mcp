import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildImage } from "../src/query/image.ts";
import { queryRunner } from "../src/query/runner.ts";
import { housesTool } from "../src/tools/houses.ts";
import { queryTool } from "../src/tools/query.ts";
import { ToolCancelledError } from "../src/tools/register.ts";
import { schemaTool } from "../src/tools/schema-tool.ts";
import { resolveMarketArg } from "../src/tools/shared.ts";
import { errorOf, FakeUpstream, FULL_MARKET, makeDeps } from "./fake-upstream.ts";
import { itemRow } from "./fixtures.ts";

const ENDLESS =
  "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt) SELECT COUNT(*) FROM cnt";

async function expectPidDead(pid: number): Promise<void> {
  const deadline = Date.now() + 3000;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    if (Date.now() > deadline) throw new Error(`child pid ${pid} still alive`);
    await Bun.sleep(50);
  }
}

describe("umbral_query guard", () => {
  test("non-read statements and forbidden keywords are query_rejected before running", async () => {
    const deps = makeDeps(new FakeUpstream());
    const rejected: string[] = [
      "ATTACH DATABASE 'x.db' AS other",
      "DETACH DATABASE other",
      "PRAGMA query_only=ON",
      "INSERT INTO listings (id) VALUES (1)",
      "UPDATE listings SET quantity = 0",
      "DELETE FROM listings",
      "WITH c AS (SELECT 1 AS x) DELETE FROM listings",
      "WITH c AS (SELECT 1 AS x) INSERT INTO listings SELECT * FROM c",
      "SELECT * FROM listings; SELECT 1",
      "SELECT * FROM pragma_table_info('listings')",
      'SELECT "attach" FROM listings',
      "SELECT load_extension('x')",
      "SELECT * FROM 'pragma_journal_mode'",
      "SELECT * FROM main.'pragma_table_info'('listings')",
      "VALUES (1)",
      "SELECT 1;;",
    ];
    for (const sql of rejected) {
      const err = await errorOf(queryTool.handler(deps, { sql, ...FULL_MARKET }));
      expect(err.code, sql).toBe("query_rejected");
    }
  });

  test("VACUUM INTO a temp path is refused and creates no file", async () => {
    const deps = makeDeps(new FakeUpstream());
    const target = join(tmpdir(), `umbral-vacuum-probe-${Date.now()}.db`);
    const err = await errorOf(
      queryTool.handler(deps, { sql: `VACUUM INTO '${target}'`, ...FULL_MARKET }),
    );
    expect(err.code).toBe("query_rejected");
    expect(existsSync(target)).toBe(false);
  });

  test("keywords inside strings and comments run normally", async () => {
    const deps = makeDeps(new FakeUpstream());
    const like = await queryTool.handler(deps, {
      sql: "SELECT id FROM listings WHERE name LIKE '%attach; DELETE%' LIMIT 1",
      ...FULL_MARKET,
    });
    expect(like.columns).toEqual(["id"]);
    const commented = await queryTool.handler(deps, {
      sql: "SELECT /* DELETE FROM listings; ATTACH x */ id FROM listings LIMIT 1",
      ...FULL_MARKET,
    });
    expect(commented.columns).toEqual(["id"]);
    const likePragma = await queryTool.handler(deps, {
      sql: "SELECT id FROM listings WHERE name LIKE '%pragma%' LIMIT 1",
      ...FULL_MARKET,
    });
    expect(likePragma.columns).toEqual(["id"]);
    // N1: trailing comments (line and block, with and without semicolon)
    // must survive the LIMIT wrapper.
    for (const sql of [
      "SELECT id FROM listings LIMIT 1 -- trailing",
      "SELECT id FROM listings; -- trailing",
      "SELECT id FROM listings LIMIT 1 /* trailing */",
      "SELECT id FROM listings; /* trailing */",
    ]) {
      const res = await queryTool.handler(deps, { sql, ...FULL_MARKET });
      expect(res.columns, sql).toEqual(["id"]);
    }
    const trailing = await queryTool.handler(deps, {
      sql: "SELECT id FROM listings LIMIT 1;",
      ...FULL_MARKET,
    });
    expect(trailing.columns).toEqual(["id"]);
  });

  test("a SQL mistake is query_failed carrying the database message", async () => {
    const deps = makeDeps(new FakeUpstream());
    const err = await errorOf(
      queryTool.handler(deps, { sql: "SELECT nope_missing_col FROM listings", ...FULL_MARKET }),
    );
    expect(err.code).toBe("query_failed");
    expect(err.message).toContain("nope_missing_col");
  });
});

describe("umbral_query execution", () => {
  test("join across recipes, materials and listings returns rows with market and publish time", async () => {
    const deps = makeDeps(new FakeUpstream());
    const res = await queryTool.handler(deps, {
      sql: "SELECT r.name AS recipe, m.item_id, l.name AS material, m.quantity FROM recipes r JOIN recipe_materials m ON m.spell = r.spell JOIN listings l ON l.id = m.item_id ORDER BY r.spell, m.item_id LIMIT 10",
      ...FULL_MARKET,
    });
    expect(res.columns).toEqual(["recipe", "item_id", "material", "quantity"]);
    expect((res.rows as unknown[][]).length).toBeGreaterThan(0);
    expect(res.market).toMatchObject({ region: "eu", house_id: 11 });
    expect(res.published_at_unix).toBeTypeOf("number");
    expect(res.item_url).toContain("{id}");
    expect(res.attribution).toMatchObject({ text: "Data by Umbral Market" });
  });

  test("more than 200 rows stops at 200 with truncated:true", async () => {
    const deps = makeDeps(new FakeUpstream());
    const res = await queryTool.handler(deps, {
      sql: "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt LIMIT 250) SELECT x FROM cnt",
      ...FULL_MARKET,
    });
    expect((res.rows as unknown[][]).length).toBe(200);
    expect(res.truncated).toBe(true);
  });

  test("Q1: EU then US queries do not serve the other region's image", async () => {
    const client = new FakeUpstream();
    client.itemRowsByRegion = {
      eu: [itemRow({ id: 9101, name: "EU Item", mkt: 100, minp: 100, med: 100 })],
      us: [itemRow({ id: 9201, name: "US Item", mkt: 200, minp: 200, med: 200 })],
    };
    const deps = makeDeps(client);
    const sql = "SELECT id, name FROM listings ORDER BY id";
    const eu = await queryTool.handler(deps, {
      sql,
      region: "eu",
      realm: "pve",
      faction: "alliance",
    });
    expect(eu.rows).toEqual([[9101, "EU Item"]]);
    const us = await queryTool.handler(deps, {
      sql,
      region: "us",
      realm: "pve",
      faction: "alliance",
    });
    expect(us.rows).toEqual([[9201, "US Item"]]);
    expect(us.market).toMatchObject({ region: "us" });
  });

  test("Q2: cross join is capped by the LIMIT wrapper (200 rows, truncated, no huge materialization)", async () => {
    const client = new FakeUpstream();
    client.itemRows = Array.from({ length: 20 }, (_, i) =>
      itemRow({ id: 6000 + i, name: `Row ${i}`, mkt: 100, minp: 100, med: 100 }),
    );
    const deps = makeDeps(client);
    const res = await queryTool.handler(deps, {
      sql: "SELECT a.id AS a_id, b.id AS b_id FROM listings a, listings b",
      ...FULL_MARKET,
    });
    expect((res.rows as unknown[][]).length).toBe(200);
    expect(res.truncated).toBe(true);
  });

  test("Q2: printf huge string returns one truncated row; zeroblob is summarized", async () => {
    const deps = makeDeps(new FakeUpstream());
    const printfRes = await queryTool.handler(deps, {
      sql: "SELECT printf('%.*c', 5000000, 'x') AS big",
      ...FULL_MARKET,
    });
    expect((printfRes.rows as unknown[][]).length).toBe(1);
    expect(printfRes.truncated).toBe(true);
    expect(JSON.stringify(printfRes).length).toBeLessThanOrEqual(60_000);
    const blobRes = await queryTool.handler(deps, {
      sql: "SELECT zeroblob(100000) AS b",
      ...FULL_MARKET,
    });
    expect(blobRes.rows).toEqual([["<blob 100000 bytes>"]]);
    expect(blobRes.truncated).toBe(true);
  });

  test("Q4: history money columns are integer copper in the image", async () => {
    const deps = makeDeps(new FakeUpstream());
    const res = await queryTool.handler(deps, {
      sql: "SELECT market_value_copper, median_copper FROM history WHERE item_id = 12360",
      ...FULL_MARKET,
    });
    expect(res.rows).toEqual([[420001, 410000]]);
  });

  test("N2: GROUP BY + ORDER BY creates no SQLite temp file", async () => {
    const { readdirSync } = await import("node:fs");
    const before = new Set(readdirSync(tmpdir()).filter((f) => f.startsWith("etilqs_")));
    const deps = makeDeps(new FakeUpstream());
    await queryTool.handler(deps, {
      sql: "SELECT name, COUNT(*) AS n FROM listings GROUP BY name ORDER BY n DESC, name LIMIT 5",
      ...FULL_MARKET,
    });
    const leaked = readdirSync(tmpdir()).filter((f) => f.startsWith("etilqs_") && !before.has(f));
    expect(leaked).toEqual([]);
  });

  test("N3: memory watchdog fails a group_concat blow-up with the 512 MB message (runner level)", async () => {
    const deps = makeDeps(new FakeUpstream());
    const market = await resolveMarketArg(deps, { ...FULL_MARKET });
    const image = buildImage({
      itemsView: await deps.store.getHouseItems(market),
      historyView: await deps.store.getHouseHistory(market),
      recipesView: await deps.store.getRecipes(),
      houses: await deps.store.getHouses("eu"),
    });
    let pid: number | undefined;
    const err = await errorOf(
      queryRunner.run(
        image,
        "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt LIMIT 800) SELECT group_concat(printf('%1000000c', 'x')) FROM cnt",
        { timeoutMs: 20_000, onChildPid: (p) => (pid = p) },
      ),
    );
    expect(err.code).toBe("query_failed");
    expect(err.message).toContain("512 MB");
    expect(pid).toBeTypeOf("number");
    await expectPidDead(pid as number);
  });

  test("a huge single value is bounded to the 60,000-character cap", async () => {
    const deps = makeDeps(new FakeUpstream());
    const res = await queryTool.handler(deps, {
      sql: "SELECT hex(randomblob(200000)) AS big",
      ...FULL_MARKET,
    });
    expect(JSON.stringify(res).length).toBeLessThanOrEqual(60_000);
    expect(res.truncated).toBe(true);
  });

  test("endless query times out and leaves no child process (runner level)", async () => {
    const deps = makeDeps(new FakeUpstream());
    const market = await resolveMarketArg(deps, { ...FULL_MARKET });
    const image = buildImage({
      itemsView: await deps.store.getHouseItems(market),
      historyView: await deps.store.getHouseHistory(market),
      recipesView: await deps.store.getRecipes(),
      houses: await deps.store.getHouses("eu"),
    });
    let pid: number | undefined;
    const err = await errorOf(
      queryRunner.run(image, ENDLESS, { timeoutMs: 700, onChildPid: (p) => (pid = p) }),
    );
    expect(err.code).toBe("query_timeout");
    expect(pid).toBeTypeOf("number");
    await expectPidDead(pid as number);
  });

  test("child re-guards write statements even when the parent guard is bypassed", async () => {
    const deps = makeDeps(new FakeUpstream());
    const market = await resolveMarketArg(deps, { ...FULL_MARKET });
    const image = buildImage({
      itemsView: await deps.store.getHouseItems(market),
      historyView: await deps.store.getHouseHistory(market),
      recipesView: await deps.store.getRecipes(),
      houses: await deps.store.getHouses("eu"),
    });
    const err = await errorOf(queryRunner.run(image, "DELETE FROM listings"));
    expect(err.code).toBe("query_rejected");
  });

  test("cancellation removes a queued waiter (max 2 concurrent)", async () => {
    const deps = makeDeps(new FakeUpstream());
    const market = await resolveMarketArg(deps, { ...FULL_MARKET });
    const image = buildImage({
      itemsView: await deps.store.getHouseItems(market),
      historyView: await deps.store.getHouseHistory(market),
      recipesView: await deps.store.getRecipes(),
      houses: await deps.store.getHouses("eu"),
    });
    const first = queryRunner.run(image, ENDLESS, { timeoutMs: 1200 });
    const second = queryRunner.run(image, ENDLESS, { timeoutMs: 1200 });
    const controller = new AbortController();
    const third = queryRunner.run(image, ENDLESS, { timeoutMs: 1200, signal: controller.signal });
    controller.abort();
    let caught: unknown;
    try {
      await third;
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ToolCancelledError);
    await errorOf(first);
    await errorOf(second);
  });

  test("another tool answers while an endless query runs (tool level)", async () => {
    const deps = makeDeps(new FakeUpstream());
    const runnerInternal = queryRunner as unknown as { defaultTimeoutMs: number };
    const original = runnerInternal.defaultTimeoutMs;
    runnerInternal.defaultTimeoutMs = 1500;
    try {
      const endless = queryTool.handler(deps, { sql: ENDLESS, ...FULL_MARKET });
      const houses = await housesTool.handler(deps, { region: "eu" });
      expect(houses.region).toBe("eu");
      const err = await errorOf(endless);
      expect(err.code).toBe("query_timeout");
    } finally {
      runnerInternal.defaultTimeoutMs = original;
    }
  });

  test("child watchdog kills an orphaned endless child after parent stdin EOF", async () => {
    const deps = makeDeps(new FakeUpstream());
    const market = await resolveMarketArg(deps, { ...FULL_MARKET });
    const image = buildImage({
      itemsView: await deps.store.getHouseItems(market),
      historyView: await deps.store.getHouseHistory(market),
      recipesView: await deps.store.getRecipes(),
      houses: await deps.store.getHouses("eu"),
    });
    const childPath = fileURLToPath(new URL("../src/query/child.ts", import.meta.url));
    const proc = Bun.spawn([process.execPath, childPath], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    proc.stdin.write(`${JSON.stringify({ sql: ENDLESS, timeoutMs: 800 })}\n`);
    proc.stdin.write(image);
    proc.stdin.end();
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    let buffered = "";
    while (!buffered.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffered += new TextDecoder().decode(chunk.value ?? new Uint8Array());
    }
    const firstLine = buffered.split("\n")[0] ?? "";
    const pid = (JSON.parse(firstLine) as { pid: number }).pid;
    expect(pid).toBeTypeOf("number");
    // Parent side (this test process) never reads again and exits the
    // child stdin already ended: the watchdog must reap it alone.
    await expectPidDead(pid);
    await proc.exited;
  });
});

describe("umbral_schema", () => {
  test("describes tables/limits and every example query runs via umbral_query", async () => {
    const deps = makeDeps(new FakeUpstream());
    const schemaRes = await schemaTool.handler(deps, {});
    expect(schemaRes.market).toBe("global");
    expect(schemaRes).not.toHaveProperty("stale");
    const tables = schemaRes.tables as Array<{ name: string; columns: Array<{ name: string }> }>;
    expect(tables.map((t) => t.name)).toEqual([
      "listings",
      "history",
      "recipes",
      "recipe_materials",
      "vendor_prices",
      "cooldowns",
      "houses",
    ]);
    const listings = tables.find((t) => t.name === "listings");
    expect(listings?.columns.map((c) => c.name)).toContain("market_value_copper");
    expect(schemaRes.limits).toMatchObject({ max_rows: 200, max_chars: 60_000, timeout_ms: 5_000 });
    const examples = schemaRes.examples as string[];
    expect(examples.length).toBeGreaterThan(0);
    for (const sql of examples) {
      const res = await queryTool.handler(deps, { sql, ...FULL_MARKET });
      expect(Array.isArray(res.columns), sql).toBe(true);
    }
  });
});
