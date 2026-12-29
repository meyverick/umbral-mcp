import { z } from "zod";

import { guardStatement } from "../query/guard.ts";
import { buildImage, getOrBuildImage } from "../query/image.ts";
import { queryRunner } from "../query/runner.ts";
import { QUERY_LIMITS } from "../query/schema-data.ts";
import { analysisMeta, buildAnalysisSnapshots } from "./analysis-shared.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { parseToolArgs, reqStringArg, type ToolDeps } from "./shared.ts";

const schema = z.object({
  sql: z.string().optional(),
  region: z.string().optional(),
  realm: z.string().optional(),
  faction: z.string().optional(),
});

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    sql: {
      type: "string",
      description:
        "One read-only SELECT (or WITH ... SELECT) statement against the tables described by umbral_schema (required)",
    },
    region: { type: "string", enum: ["eu", "us"] },
    realm: { type: "string", enum: ["normal", "pve", "pvp", "rp", "rppvp"] },
    faction: {
      type: "string",
      enum: ["alliance", "horde", "neutral"],
      description: "neutral = Blackwater (15% auction cut; faction houses 5%)",
    },
  },
  required: ["sql"],
};

async function handler(
  deps: ToolDeps,
  rawArgs: unknown,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const sql = guardStatement(reqStringArg(args.sql, "sql"));
  const snapshots = await buildAnalysisSnapshots(
    deps,
    { region: args.region, realm: args.realm, faction: args.faction },
    {
      priceBasis: "market",
      intermediates: "none",
      overridesRaw: undefined,
      needsHistory: true,
    },
  );
  const houses = await deps.store.getHouses(snapshots.market.region);
  const recipesView = snapshots.recipesView as NonNullable<typeof snapshots.recipesView>;
  const historyView = snapshots.historyView as NonNullable<typeof snapshots.historyView>;
  const imageKey = `${snapshots.market.region}|${snapshots.market.houseId}|${snapshots.itemsView.publishedAtUnixSec}|${historyView.publishedAtUnixSec}|${recipesView.fetchedAtMs}`;
  const image = getOrBuildImage(deps.store, imageKey, () =>
    buildImage({ itemsView: snapshots.itemsView, historyView, recipesView, houses }),
  );
  const outcome = await queryRunner.run(image, sql, { signal });

  let columns = [...outcome.columns];
  let rows = outcome.rows.slice(0, QUERY_LIMITS.maxRows);
  let truncated = outcome.truncated || outcome.rows.length > QUERY_LIMITS.maxRows;
  const buildResult = () => ({
    ...analysisMeta(deps, snapshots),
    columns,
    rows,
    row_count: rows.length,
    truncated,
    item_url: "https://umbralmarket.com/forever/item/{id}",
  });
  let result = buildResult();
  while (JSON.stringify(result).length > QUERY_LIMITS.maxChars) {
    if (rows.length > 1) {
      rows = rows.slice(0, -1);
      truncated = true;
      result = buildResult();
      continue;
    }
    // Single huge value (or column name): halve the longest string until it fits.
    let longest: { where: "column" | "value"; index: number; length: number } | undefined;
    columns.forEach((name, index) => {
      if (!longest || name.length > longest.length)
        longest = { where: "column", index, length: name.length };
    });
    (rows[0] ?? []).forEach((value, index) => {
      if (typeof value === "string" && (!longest || value.length > longest.length)) {
        longest = { where: "value", index, length: value.length };
      }
    });
    const target = longest as
      | { where: "column" | "value"; index: number; length: number }
      | undefined;
    if (!target || target.length <= 100) break;
    const cut = Math.max(100, Math.floor(target.length / 2));
    if (target.where === "column") {
      columns = columns.map((name, i) => (i === target.index ? name.slice(0, cut) : name));
    } else {
      rows = rows.map((row, r) =>
        r === 0
          ? row.map((v, i) => (i === target.index && typeof v === "string" ? v.slice(0, cut) : v))
          : row,
      );
    }
    truncated = true;
    result = buildResult();
  }
  return result;
}

export const queryTool: ToolDef<typeof schema> = {
  name: "umbral_query",
  description:
    "Run one read-only SQL SELECT (or WITH ... SELECT) against the chosen market's data (listings, history, recipes and materials, vendor prices, cooldowns, houses — see umbral_schema for columns; money is integer copper in _copper columns). Anything else is refused before it runs; the query executes in a killable child on a read-only copy with a 5-second timeout, at most 200 rows and 60,000 characters. Arguments: sql (required), region/realm/faction (market).",
  schema,
  jsonSchema,
  handler,
};
