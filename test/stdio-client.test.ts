import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ENTRYPOINT = join(import.meta.dir, "..", "src", "main.ts");
const PRELOAD = join(import.meta.dir, "stdio-preload.ts");

function envWithoutMarket(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      key !== "UMBRAL_REGION" &&
      key !== "UMBRAL_REALM" &&
      key !== "UMBRAL_FACTION"
    ) {
      env[key] = value;
    }
  }
  return env;
}

function markerPath(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "umbral-stdio-"));
  return { dir, path: join(dir, "markers.log") };
}

async function waitForMarker(path: string, needle: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(path) && readFileSync(path, "utf8").includes(needle)) return;
    if (Date.now() > deadline) throw new Error(`marker "${needle}" never appeared`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function markerCount(path: string, needle: string): number {
  if (!existsSync(path)) return 0;
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line === needle).length;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not settle within ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function textOf(call: unknown): string {
  const content = (call as { content: unknown }).content as Array<{
    type: string;
    text?: string;
  }>;
  const first = content[0];
  if (first?.type !== "text" || typeof first.text !== "string") {
    throw new Error("expected text content");
  }
  return first.text;
}

function makeTransport(marker: string, searchDelayMs: number): StdioClientTransport {
  return new StdioClientTransport({
    command: process.execPath,
    args: ["--preload", PRELOAD, ENTRYPOINT],
    env: {
      ...envWithoutMarket(),
      UMBRAL_TEST_MARKER_FILE: marker,
      UMBRAL_TEST_SEARCH_DELAY_MS: String(searchDelayMs),
    },
  });
}

describe("umbral over real stdio (SDK client + injected preload)", () => {
  test("seeded cache plus a pending search: stdin EOF exits the child promptly", async () => {
    const { dir, path } = markerPath();
    const transport = makeTransport(path, 15_000);
    const client = new Client({ name: "umbral-stdio-test", version: "0.0.1" });
    try {
      await client.connect(transport);
      const listed = await client.listTools();
      expect(listed.tools).toHaveLength(12);

      const first = await client.callTool({ name: "umbral_recipes", arguments: {} });
      const second = await client.callTool({ name: "umbral_recipes", arguments: {} });
      expect(JSON.parse(textOf(first)).page.total).toBeGreaterThan(0);
      expect(JSON.parse(textOf(second)).page.total).toBeGreaterThan(0);
      await waitForMarker(path, "fetch:recipes");
      expect(markerCount(path, "fetch:recipes")).toBe(1);

      const pending = client.callTool({
        name: "umbral_search",
        arguments: { query: "thorium" },
      });
      const guarded = pending.then(
        () => null,
        (err: unknown) => err,
      );
      await waitForMarker(path, "search-pending");

      // Closing the transport ends the child's stdin while its search
      // fetch is still gated on a 15s timer; EOF must end the process.
      await withTimeout(transport.close(), 2_000, "transport close on EOF");
      const settled = await withTimeout(guarded, 2_000, "pending call after EOF");
      expect(settled).not.toBeNull();
    } finally {
      try {
        await withTimeout(transport.close(), 2_000, "teardown close");
      } catch {
        // Already closed by the test body.
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cancelling one real request ends its wait while the shared search completes for the other", async () => {
    const { dir, path } = markerPath();
    const transport = makeTransport(path, 400);
    const client = new Client({ name: "umbral-stdio-test", version: "0.0.1" });
    try {
      await client.connect(transport);

      const controller = new AbortController();
      const first = client.callTool(
        { name: "umbral_search", arguments: { query: "thorium" } },
        undefined,
        { signal: controller.signal },
      );
      const firstSettled = first.then(
        () => null,
        (err: unknown) => err,
      );
      await waitForMarker(path, "search-pending");

      const second = client.callTool({
        name: "umbral_search",
        arguments: { query: "thorium" },
      });
      controller.abort();

      const firstErr = await withTimeout(firstSettled, 2_000, "cancelled call");
      expect(firstErr).not.toBeNull();

      const secondResult = await withTimeout(second, 5_000, "surviving call");
      const parsed = JSON.parse(textOf(secondResult)) as {
        items: Array<{ id: number }>;
      };
      expect(parsed.items[0]?.id).toBe(12809);
      expect(markerCount(path, "fetch:search")).toBe(1);
    } finally {
      try {
        await withTimeout(transport.close(), 2_000, "teardown close");
      } catch {
        // Already closed.
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
