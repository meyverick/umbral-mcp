import { z } from "zod";

import { itemUrl } from "../format.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import {
  isoFromUnix,
  marketSummaryOf,
  metaFor,
  moneyPair,
  nowOf,
  parseToolArgs,
  resolveItemIdForHouse,
  resolveMarketArg,
  staleAt,
  type ToolDeps,
} from "./shared.ts";

const schema = z.object({
  item: z.union([z.number(), z.string()]).optional(),
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    item: { type: ["string", "number"], description: "Item id or exact item name (required)" },
    region: { type: "string", enum: ["eu", "us"] },
    realm: { type: "string", enum: ["normal", "pve", "pvp", "rp", "rppvp"] },
    faction: {
      type: "string",
      enum: ["alliance", "horde", "neutral"],
      description: "neutral = Blackwater",
    },
  },
  required: ["item"],
};

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const market = await resolveMarketArg(deps, {
    region: args.region,
    realm: args.realm,
    faction: args.faction,
  });
  const id = await resolveItemIdForHouse(deps, market, args.item);
  const response = await deps.store.getTooltip(market, id);
  const nowMs = nowOf(deps);
  const price = response.price;

  return {
    ...metaFor(deps, {
      market: marketSummaryOf(market),
      publishedAtUnixSec: price?.publishedUnixSec ?? market.publishedAtUnixSec ?? null,
    }),
    item: {
      id,
      name: response.name,
      quality: response.quality,
      url: itemUrl(id),
      icon: response.icon ?? null,
    },
    lines: response.lines.map((line) => ({
      text: line.text ?? null,
      color: line.color ?? null,
      right_text: line.rightText ?? null,
      kind: line.kind ?? null,
      // Money lines carry upstream `m` as an integer-copper pair;
      // lines without one report both null, never a guessed amount.
      ...moneyPair("amount", line.amountCopper ?? null),
    })),
    notes: [...response.notes],
    price: price
      ? {
          house_id: market.houseId,
          ...moneyPair("min_price", price.minPriceCopper),
          ...moneyPair("market_value", price.marketValueCopper),
          quantity: price.quantity,
          published_at: isoFromUnix(price.publishedUnixSec),
          published_at_unix: price.publishedUnixSec,
          stale: staleAt(price.publishedUnixSec, nowMs),
        }
      : null,
  };
}

export const tooltipTool: ToolDef<typeof schema> = {
  name: "umbral_tooltip",
  description:
    "Get an item's in-game tooltip lines with the selected house's current lowest/market price. Arguments: item (id or exact name, required), region/realm/faction (market).",
  schema,
  jsonSchema,
  handler,
};
