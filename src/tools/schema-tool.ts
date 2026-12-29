import { z } from "zod";

import { EXAMPLE_QUERIES, QUERY_LIMITS, TABLES } from "../query/schema-data.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { metaFor, parseToolArgs, type ToolDeps } from "./shared.ts";

const schema = z.object({});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {},
};

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  parseToolArgs(schema, rawArgs ?? {});
  return {
    ...metaFor(deps, { omitStaleWhenUnpublished: true }),
    market: "global",
    tables: TABLES,
    limits: {
      max_rows: QUERY_LIMITS.maxRows,
      max_chars: QUERY_LIMITS.maxChars,
      timeout_ms: QUERY_LIMITS.timeoutMs,
      max_concurrent: QUERY_LIMITS.maxConcurrent,
      max_memory_mb: Math.round(QUERY_LIMITS.maxMemoryBytes / 1024 / 1024),
    },
    money_unit: "copper (integer copper in *_copper columns)",
    examples: [...EXAMPLE_QUERIES],
  };
}

export const schemaTool: ToolDef<typeof schema> = {
  name: "umbral_schema",
  description:
    "Describe the SQL tables available to umbral_query (listings, history, recipes, recipe_materials, vendor_prices, cooldowns, houses) with columns, units and limits, plus example queries that can be run verbatim. Money is integer copper in *_copper columns. Arguments: none.",
  schema,
  jsonSchema,
  handler,
};
