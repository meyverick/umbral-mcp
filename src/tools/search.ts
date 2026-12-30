import { z } from "zod";

import { UmbralError } from "../errors.ts";
import { buildPagedResult, itemUrl } from "../format.ts";
import { parseSearchResponse } from "../parse.ts";
import type { ToolDef, ToolJsonSchema } from "./register.ts";
import { intArg, metaFor, parseToolArgs, reqStringArg, type ToolDeps } from "./shared.ts";

const schema = z.object({
  query: z.string().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

/** Upstream /search rejects shorter queries with HTTP 400 quoting its REST URL. */
export const SEARCH_MIN_QUERY_LENGTH = 2;

/** Rejects a search query (or a name resolved through search) under the upstream minimum, before any request is sent. */
export function assertSearchableQuery(query: string, label = "query"): void {
  const trimmed = query.trim();
  if (trimmed.length < SEARCH_MIN_QUERY_LENGTH) {
    throw new UmbralError(
      "validation",
      `${label} must be at least ${SEARCH_MIN_QUERY_LENGTH} characters; got ${JSON.stringify(trimmed)}.`,
    );
  }
}

const jsonSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: {
      type: "string",
      minLength: SEARCH_MIN_QUERY_LENGTH,
      description: "Item name text or item id (required, at least 2 characters)",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 50,
      description: "Matches per page (default 20, maximum 50)",
    },
    offset: { type: "integer", minimum: 0, description: "Offset within the capped ranked set" },
  },
  required: ["query"],
};

export const SEARCH_MAX_LIMIT = 50;
export const SEARCH_DEFAULT_LIMIT = 20;
/** Upstream caps search at 50 with no offset/total; each lookup fetches that capped set once. */
export const SEARCH_FETCH_LIMIT = 50;

async function handler(deps: ToolDeps, rawArgs: unknown): Promise<Record<string, unknown>> {
  const args = parseToolArgs(schema, rawArgs);
  const query = reqStringArg(args.query, "query");
  assertSearchableQuery(query);
  if (query.length > 80) {
    throw new UmbralError(
      "validation",
      `query must be at most 80 characters; got ${query.length}.`,
    );
  }
  const limit = intArg(args.limit, "limit") ?? SEARCH_DEFAULT_LIMIT;
  if (limit < 1 || limit > SEARCH_MAX_LIMIT) {
    throw new UmbralError(
      "validation",
      `limit must be an integer between 1 and ${SEARCH_MAX_LIMIT} (maximum ${SEARCH_MAX_LIMIT}, default ${SEARCH_DEFAULT_LIMIT}); got ${limit}.`,
    );
  }
  const offset = intArg(args.offset, "offset", { min: 0 }) ?? 0;

  const raw = await deps.client.getJson("/api/forever/v1/search", {
    q: query,
    limit: SEARCH_FETCH_LIMIT,
  });
  const parsed = parseSearchResponse(raw);
  const mapped = parsed.items.map((item) => ({
    id: item.id,
    name: item.name,
    quality: item.quality,
    url: itemUrl(item.id),
  }));

  return buildPagedResult(mapped, {
    limit,
    offset,
    make: (pageRows, page) => ({
      ...metaFor(deps, { omitStaleWhenUnpublished: true }),
      market: "global",
      query: parsed.query,
      // page.total is the size of the capped upstream set (≤50), not a
      // grand total; source_may_have_more flags a full 50-row fetch.
      source_may_have_more: parsed.items.length === SEARCH_FETCH_LIMIT,
      items: pageRows,
      page,
    }),
  });
}

export const searchTool: ToolDef<typeof schema> = {
  name: "umbral_search",
  description:
    "Find listed items by part of a name or an item id across all houses. Upstream caps ranked matches at 50 (no server offset/total): this fetches that capped set once per call and pages it locally (limit 1-50, default 20; page.total is the capped-set size and source_may_have_more flags a full 50). Arguments: query (required, at least 2 characters), limit, offset.",
  schema,
  jsonSchema,
  handler,
};
