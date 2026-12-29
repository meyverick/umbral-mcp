// Shared tool registration on the low-level SDK Server: one dispatch
// path for every tool. The advertised JSON Schemas are accurate
// (required fields included), while argument validation happens in the
// handlers so wrong types and missing required arguments surface as
// bounded structured `{error:{code:"validation",...}}` results instead
// of SDK-level validation text. Cancellation ends only the cancelled
// caller's wait; shared upstream/store work keeps running for others.

import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";

import { toErrorResult, toOkResult, UmbralError } from "../errors.ts";
import type { ToolDeps } from "./shared.ts";

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export class ToolCancelledError extends Error {
  constructor() {
    super("Tool call cancelled by the client.");
    this.name = "ToolCancelledError";
  }
}

/**
 * Races shared work against an abort signal. Rejecting here only ends
 * this caller's wait; `promise` itself is never cancelled, so other
 * callers sharing the same fetch still receive its result.
 */
export async function runWithCancellation<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) throw new ToolCancelledError();
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new ToolCancelledError());
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export interface ToolJsonSchema {
  type: "object";
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties?: boolean;
}

/**
 * Advertised schemas reject unknown arguments everywhere: every
 * object node (top level and nested array entries such as `items[]`
 * and `price_overrides[]`) carries `additionalProperties: false`.
 */
function withAdditionalPropertiesFalse(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    out[key] = withAdditionalPropertiesInValue(value);
  }
  if (schema.type === "object" && !("additionalProperties" in out)) {
    out.additionalProperties = false;
  }
  return out;
}

function withAdditionalPropertiesInValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => withAdditionalPropertiesInValue(entry));
  if (value !== null && typeof value === "object") {
    return withAdditionalPropertiesFalse(value as Record<string, unknown>);
  }
  return value;
}

export interface ToolDef<S extends z.ZodObject<z.ZodRawShape>> {
  name: string;
  description: string;
  schema: S;
  jsonSchema: ToolJsonSchema;
  handler: (
    deps: ToolDeps,
    args: unknown,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
}

export function registerToolHandlers(
  server: Server,
  deps: ToolDeps,
  defs: readonly ToolDef<z.ZodObject<z.ZodRawShape>>[],
): void {
  const byName = new Map(defs.map((def) => [def.name, def]));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: defs.map((def) => ({
      name: def.name,
      description: def.description,
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: withAdditionalPropertiesFalse(
        def.jsonSchema as unknown as Record<string, unknown>,
      ),
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    const def = byName.get(name);
    if (!def) {
      return toErrorResult(
        new UmbralError(
          "validation",
          `Unknown tool "${name}": available tools are ${defs.map((d) => d.name).join(", ")}.`,
        ),
      );
    }
    const rawArgs: unknown = request.params.arguments ?? {};
    if (typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
      return toErrorResult(new UmbralError("validation", "Tool arguments must be a JSON object."));
    }
    try {
      const data = await runWithCancellation(
        def.handler(deps, rawArgs, extra.signal),
        extra.signal,
      );
      return toOkResult(data);
    } catch (err) {
      if (err instanceof ToolCancelledError) throw err;
      return toErrorResult(err);
    }
  });
}
