// Live smoke check (task 8.1): one logical request per endpoint
// against the real Umbral Market site, through the real upstream
// client, response parsers, snapshot store and tool handlers.
// Run manually: `bun run live`. It is NOT part of the test suite or
// the package gate, writes nothing to disk, and prints only status
// and timing lines. Market defaults can be set with UMBRAL_REGION /
// UMBRAL_REALM / UMBRAL_FACTION (defaults: eu / normal / alliance).
// Exits non-zero when any step fails to parse or a tool errors.
// Later steps reuse the store's cached snapshots; no endpoint is
// pulled more than once by this script.

import { parseConfig } from "../src/config.ts";
import { UmbralError } from "../src/errors.ts";
import { SnapshotStore } from "../src/store.ts";
import { compareHousesTool } from "../src/tools/compare-houses.ts";
import { craftCostTool } from "../src/tools/craft-cost.ts";
import { craftingProfitTool } from "../src/tools/crafting-profit.ts";
import { dealsTool } from "../src/tools/deals.ts";
import { houseHistoryTool } from "../src/tools/house-history.ts";
import { houseItemsTool } from "../src/tools/house-items.ts";
import { housesTool } from "../src/tools/houses.ts";
import { itemTool } from "../src/tools/item.ts";
import { marketSummaryTool } from "../src/tools/market-summary.ts";
import { queryTool } from "../src/tools/query.ts";
import { schemaTool } from "../src/tools/schema-tool.ts";
import { itemHistoryTool } from "../src/tools/item-history.ts";
import { priceCheckTool } from "../src/tools/price-check.ts";
import { recipesTool } from "../src/tools/recipes.ts";
import { searchTool } from "../src/tools/search.ts";
import type { ToolDeps } from "../src/tools/shared.ts";
import { shoppingListTool } from "../src/tools/shopping-list.ts";
import { tooltipTool } from "../src/tools/tooltip.ts";
import { trendsTool } from "../src/tools/trends.ts";
import { UmbralUpstream } from "../src/upstream.ts";

interface StepResult {
  name: string;
  ok: boolean;
  ms: number;
}

async function step(
  name: string,
  run: () => Promise<unknown>,
  results: StepResult[],
): Promise<unknown> {
  const started = performance.now();
  try {
    const value = await run();
    const ms = Math.round(performance.now() - started);
    results.push({ name, ok: true, ms });
    console.log(`OK   ${name} ${ms}ms`);
    return value;
  } catch (err) {
    const ms = Math.round(performance.now() - started);
    results.push({ name, ok: false, ms });
    if (err instanceof UmbralError) {
      console.log(`FAIL ${name} ${ms}ms ${err.code}: ${err.message}`);
    } else {
      console.log(`FAIL ${name} ${ms}ms ${err instanceof Error ? err.message : String(err)}`);
    }
    return undefined;
  }
}

async function main(): Promise<number> {
  const parsed = parseConfig([], {
    UMBRAL_REGION: process.env.UMBRAL_REGION ?? "eu",
    UMBRAL_REALM: process.env.UMBRAL_REALM ?? "normal",
    UMBRAL_FACTION: process.env.UMBRAL_FACTION ?? "alliance",
  });
  if (parsed.kind !== "ok") {
    console.log("FAIL config: live script needs a valid market (UMBRAL_REGION/REALM/FACTION).");
    return 1;
  }
  const client = new UmbralUpstream();
  const store = new SnapshotStore({ client });
  const deps: ToolDeps = { config: parsed.config, store, client, now: () => Date.now() };
  const market = { region: "eu", realm: "pve", faction: "alliance" } as const;

  const results: StepResult[] = [];
  const startedAll = performance.now();

  await step("umbral_houses", () => housesTool.handler(deps, { region: "eu" }), results);

  const search = (await step(
    "umbral_search",
    () => searchTool.handler(deps, { query: "thorium" }),
    results,
  )) as Record<string, unknown> | undefined;
  const searchItems = (search?.items as Array<Record<string, unknown>>) ?? [];
  const itemId = typeof searchItems[0]?.id === "number" ? (searchItems[0].id as number) : 12360;

  await step("umbral_house_items", () => houseItemsTool.handler(deps, { ...market }), results);
  await step("umbral_item", () => itemTool.handler(deps, { item: itemId, region: "eu" }), results);
  await step(
    "umbral_tooltip",
    () => tooltipTool.handler(deps, { item: itemId, ...market }),
    results,
  );
  // Item 728 is the live regression case: its tooltip has `hr`
  // separator lines (no text) and a money line whose amount must
  // survive parsing as an integer-copper pair.
  await step(
    "umbral_tooltip_money_728",
    async () => {
      const res = await tooltipTool.handler(deps, { item: 728, ...market });
      const lines = res.lines as Array<Record<string, unknown>>;
      if (!lines.some((line) => line.kind === "hr")) {
        throw new Error("item 728 tooltip has no hr line");
      }
      const money = lines.find((line) => typeof line.amount === "number");
      if (!money || typeof money.amount_text !== "string") {
        throw new Error(
          `item 728 tooltip has no money amount; lines: ${JSON.stringify(lines)}`,
        );
      }
      return res;
    },
    results,
  );
  await step(
    "umbral_item_history",
    () => itemHistoryTool.handler(deps, { item: itemId, ...market, period: "7d" }),
    results,
  );
  await step(
    "umbral_house_history",
    () => houseHistoryTool.handler(deps, { ...market }),
    results,
  );

  const recipes = (await step(
    "umbral_recipes",
    () => recipesTool.handler(deps, {}),
    results,
  )) as Record<string, unknown> | undefined;
  const recipeRows = (recipes?.rows as Array<Record<string, unknown>>) ?? [];
  const productRow = recipeRows.find((row) => {
    const product = row.product as Record<string, unknown> | null;
    return product !== null && typeof product.id === "number";
  });
  const productId =
    typeof productRow?.product === "object" && productRow.product !== null
      ? ((productRow.product as Record<string, unknown>).id as number)
      : itemId;

  await step(
    "umbral_craft_cost",
    () => craftCostTool.handler(deps, { item: productId, ...market }),
    results,
  );
  await step(
    "umbral_shopping_list",
    () => shoppingListTool.handler(deps, { items: [{ item: productId, quantity: 1 }], ...market }),
    results,
  );
  await step(
    "umbral_price_check",
    () => priceCheckTool.handler(deps, { items: [{ item: itemId, quantity: 1 }], ...market }),
    results,
  );
  await step(
    "umbral_crafting_profit",
    () => craftingProfitTool.handler(deps, { ...market }),
    results,
  );
  await step("umbral_deals", () => dealsTool.handler(deps, { ...market }), results);
  await step("umbral_trends", () => trendsTool.handler(deps, { ...market }), results);
  await step(
    "umbral_compare_houses",
    () => compareHousesTool.handler(deps, { ...market }),
    results,
  );
  await step(
    "umbral_market_summary",
    () => marketSummaryTool.handler(deps, { ...market }),
    results,
  );
  await step("umbral_schema", () => schemaTool.handler(deps, {}), results);
  await step(
    "umbral_query",
    () =>
      queryTool.handler(deps, {
        sql: "SELECT id, name, min_price_copper FROM listings ORDER BY min_price_copper DESC LIMIT 5",
        ...market,
      }),
    results,
  );

  const failed = results.filter((result) => !result.ok);
  const totalMs = Math.round(performance.now() - startedAll);
  console.log(
    `live: ${failed.length === 0 ? "PASS" : "FAIL"} (${results.length - failed.length}/${results.length} steps ok, ${totalMs}ms total, ${client.requestCount} HTTP requests)`,
  );
  return failed.length === 0 ? 0 : 1;
}

process.exit(await main());
