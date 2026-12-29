import { Server } from "@modelcontextprotocol/sdk/server/index.js";

import { craftCostTool } from "./tools/craft-cost.ts";
import { craftingProfitTool } from "./tools/crafting-profit.ts";
import { houseHistoryTool } from "./tools/house-history.ts";
import { houseItemsTool } from "./tools/house-items.ts";
import { housesTool } from "./tools/houses.ts";
import { itemTool } from "./tools/item.ts";
import { itemHistoryTool } from "./tools/item-history.ts";
import { priceCheckTool } from "./tools/price-check.ts";
import { recipesTool } from "./tools/recipes.ts";
import { registerToolHandlers } from "./tools/register.ts";
import { searchTool } from "./tools/search.ts";
import type { ToolDeps } from "./tools/shared.ts";
import { shoppingListTool } from "./tools/shopping-list.ts";
import { tooltipTool } from "./tools/tooltip.ts";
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
  ]);

  return server;
}
