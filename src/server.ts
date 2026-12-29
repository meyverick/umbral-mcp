import { Server } from "@modelcontextprotocol/sdk/server/index.js";

import { compareHousesTool } from "./tools/compare-houses.ts";
import { craftCostTool } from "./tools/craft-cost.ts";
import { craftingProfitTool } from "./tools/crafting-profit.ts";
import { dealsTool } from "./tools/deals.ts";
import { houseHistoryTool } from "./tools/house-history.ts";
import { houseItemsTool } from "./tools/house-items.ts";
import { housesTool } from "./tools/houses.ts";
import { itemTool } from "./tools/item.ts";
import { itemHistoryTool } from "./tools/item-history.ts";
import { marketSummaryTool } from "./tools/market-summary.ts";
import { priceCheckTool } from "./tools/price-check.ts";
import { queryTool } from "./tools/query.ts";
import { recipesTool } from "./tools/recipes.ts";
import { registerToolHandlers } from "./tools/register.ts";
import { schemaTool } from "./tools/schema-tool.ts";
import { searchTool } from "./tools/search.ts";
import type { ToolDeps } from "./tools/shared.ts";
import { shoppingListTool } from "./tools/shopping-list.ts";
import { tooltipTool } from "./tools/tooltip.ts";
import { trendsTool } from "./tools/trends.ts";
import { SERVER_NAME, VERSION } from "./version.ts";

export type { ToolDeps } from "./tools/shared.ts";

/** Raw data tools plus the crafting/price analysis tools wired so far. */
export const TOOL_NAMES = [
  "umbral_houses",
  "umbral_search",
  "umbral_item",
  "umbral_item_history",
  "umbral_tooltip",
  "umbral_house_items",
  "umbral_house_history",
  "umbral_recipes",
  "umbral_crafting_profit",
  "umbral_craft_cost",
  "umbral_shopping_list",
  "umbral_price_check",
  "umbral_deals",
  "umbral_trends",
  "umbral_compare_houses",
  "umbral_market_summary",
  "umbral_query",
  "umbral_schema",
] as const;

export function createServer(deps: ToolDeps): Server {
  const server = new Server(
    {
      name: SERVER_NAME,
      version: VERSION,
    },
    { capabilities: { tools: {} } },
  );

  registerToolHandlers(server, deps, [
    housesTool,
    searchTool,
    itemTool,
    itemHistoryTool,
    tooltipTool,
    houseItemsTool,
    houseHistoryTool,
    recipesTool,
    craftingProfitTool,
    craftCostTool,
    shoppingListTool,
    priceCheckTool,
    dealsTool,
    trendsTool,
    compareHousesTool,
    marketSummaryTool,
    queryTool,
    schemaTool,
  ]);

  return server;
}
