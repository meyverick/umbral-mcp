import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const ENTRYPOINT = join(import.meta.dir, "..", "src", "main.ts");
const TIMEOUT_MS = 8_000;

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

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  result?: Record<string, unknown>;
  error?: unknown;
  params?: Record<string, unknown>;
}

/** A spawned `umbral` stdio server speaking raw JSON-RPC lines. */
class StdioSession {
  readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private buffer = "";
  private readonly lines: string[] = [];
  private waiters: Array<() => void> = [];

  constructor() {
    this.proc = Bun.spawn([process.execPath, ENTRYPOINT], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: envWithoutMarket(),
    });
    void this.pump();
  }

  private async pump(): Promise<void> {
    const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        this.buffer += decoder.decode(value, { stream: true });
        let newline = this.buffer.indexOf("\n");
        while (newline >= 0) {
          const line = this.buffer.slice(0, newline).trim();
          this.buffer = this.buffer.slice(newline + 1);
          if (line.length > 0) {
            this.lines.push(line);
            const pending = this.waiters.splice(0);
            for (const wake of pending) wake();
          }
          newline = this.buffer.indexOf("\n");
        }
      }
    } catch {
      // Process ended; readers see what arrived.
    }
  }

  async send(message: Record<string, unknown>): Promise<void> {
    await this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private async nextLine(timeoutMs = TIMEOUT_MS): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (this.lines.length === 0) {
      if (Date.now() > deadline) throw new Error("timed out waiting for a stdout line");
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    return this.lines.shift() as string;
  }

  /** Reads protocol messages until one carries `id`; every line must parse as JSON-RPC. */
  async readResponse(id: number): Promise<JsonRpcMessage> {
    const deadline = Date.now() + TIMEOUT_MS;
    for (;;) {
      const line = await this.nextLine(Math.max(1, deadline - Date.now()));
      const parsed = JSON.parse(line) as JsonRpcMessage;
      expect(parsed.jsonrpc).toBe("2.0");
      if (parsed.id === id) return parsed;
    }
  }

  async waitForExit(timeoutMs = TIMEOUT_MS): Promise<number> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("process did not exit in time")), timeoutMs);
    });
    try {
      return await Promise.race([this.proc.exited, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async closeStdinAndWait(): Promise<number> {
    this.proc.stdin.end();
    return this.waitForExit();
  }

  killIfRunning(): void {
    if (this.proc.exitCode === null) this.proc.kill();
  }
}

async function initialize(session: StdioSession): Promise<JsonRpcMessage> {
  await session.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "umbral-stdio-test", version: "0.0.1" },
    },
  });
  const init = await session.readResponse(1);
  await session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  return init;
}

describe("umbral stdio server", () => {
  test("handshakes as 'umbral', lists exactly eighteen annotated tools, and calls one offline", async () => {
    const session = new StdioSession();
    try {
      const init = await initialize(session);
      const serverInfo = init.result?.serverInfo as Record<string, unknown> | undefined;
      expect(serverInfo?.name).toBe("umbral");

      await session.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      const listed = await session.readResponse(2);
      const tools = listed.result?.tools as Array<Record<string, unknown>>;
      expect(tools.map((t) => t.name).sort()).toEqual([
        "umbral_compare_houses",
        "umbral_craft_cost",
        "umbral_crafting_profit",
        "umbral_deals",
        "umbral_house_history",
        "umbral_house_items",
        "umbral_houses",
        "umbral_item",
        "umbral_item_history",
        "umbral_market_summary",
        "umbral_price_check",
        "umbral_query",
        "umbral_recipes",
        "umbral_schema",
        "umbral_search",
        "umbral_shopping_list",
        "umbral_tooltip",
        "umbral_trends",
      ]);
      for (const tool of tools) {
        expect(tool.annotations).toMatchObject({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        });
        expect(typeof tool.description).toBe("string");
        expect((tool.description as string).length).toBeGreaterThan(20);
      }

      // No market configured (env stripped): the call fails locally as a
      // structured market_not_set result without any network use.
      await session.send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "umbral_houses", arguments: {} },
      });
      const call = await session.readResponse(3);
      const result = call.result as Record<string, unknown>;
      expect(result.isError).toBe(true);
      const content = result.content as Array<Record<string, unknown>>;
      const parsed = JSON.parse(content[0]?.text as string) as {
        error: { code: string; message: string };
      };
      expect(parsed.error.code).toBe("market_not_set");
      expect(parsed.error.message).toContain("UMBRAL_REGION");

      // A (late) cancellation notification must not wedge the server.
      await session.send({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 3 },
      });
      await session.send({ jsonrpc: "2.0", id: 4, method: "tools/list", params: {} });
      const relisted = await session.readResponse(4);
      const relistedTools = relisted.result?.tools;
      if (!Array.isArray(relistedTools))
        throw new Error("expected tools array in relisted response");
      expect(relistedTools.length).toBe(18);
    } finally {
      session.killIfRunning();
    }
  });

  test("exits when stdin closes while idle", async () => {
    const session = new StdioSession();
    try {
      await initialize(session);
      expect(await session.closeStdinAndWait()).toBe(0);
    } finally {
      session.killIfRunning();
    }
  });

  test("starts and exits cleanly with no configuration at all", async () => {
    const session = new StdioSession();
    try {
      expect(await session.closeStdinAndWait()).toBe(0);
    } finally {
      session.killIfRunning();
    }
  });
});
