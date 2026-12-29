import { z } from "zod";

import { FACTIONS, type Faction } from "../types.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { isoFromUnix, metaFor, parseToolArgs, resolveRegionArg, type ToolDeps } from "./shared.ts";

const schema = z.object({
  region: z.string().optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    region: {
      type: "string",
      enum: ["eu", "us"],
      description: "Market region (default: UMBRAL_REGION)",
    },
  },
};

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const region = resolveRegionArg(deps, args.region);
  const snapshot = await deps.store.getHouses(region);
  const data = snapshot.data;

  const sets = data.sets.map((set) => {
    const houses = {} as Record<Faction, Record<string, number | null>>;
    for (const faction of FACTIONS) {
      houses[faction] = {
        house_id: set.houses[faction],
        listings: set.listings?.[faction] ?? null,
        n_items: set.nItems?.[faction] ?? null,
      };
    }
    return {
      set: set.set,
      label: set.label,
      realm: set.ruleset,
      empty: set.empty,
      published_at: set.updatedUnixSec !== undefined ? isoFromUnix(set.updatedUnixSec) : null,
      published_at_unix: set.updatedUnixSec ?? null,
      houses,
    };
  });

  return {
    ...metaFor(deps, { publishedAtUnixSec: data.updatedUnixSec }),
    market: { region },
    region,
    default_set: data.defaultSet ?? null,
    sets,
  };
}

export const housesTool: ToolDef<typeof schema> = {
  name: "umbral_houses",
  description:
    "List every realm type of a region with its Alliance, Horde and Blackwater house ids, auction/item counts and publish time; empty realm types are marked. Arguments: region (eu|us; from UMBRAL_REGION when omitted).",
  schema,
  jsonSchema,
  handler,
};
