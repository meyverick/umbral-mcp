// Query child process: loads a serialized SQLite image read-only
// from stdin, re-runs the statement guard, inspects EXPLAIN opcodes
// (second layer: any write/attach opcode is rejected), then streams
// at most 201 rows to stdout as JSON lines. Protocol on stdout:
//   {"pid":n} {"columns":[...]} {"row":[...]}* {"done":true,"truncated":bool}
// or a single {"error":{code,message}} line. A watchdog worker kills
// this process at the timeout even if the main thread is blocked in
// SQLite and even if the parent process has died.

import { Database } from "bun:sqlite";

import { UmbralError } from "../errors.ts";
import { guardStatement } from "./guard.ts";
import { QUERY_LIMITS } from "./schema-data.ts";

// The statement is wrapped as SELECT * FROM (<statement>) LIMIT 202
// so at most 202 rows are ever materialized; the parent/tool layer
// returns 200 and reports truncation when a 201st row exists.
const WRAPPER_LIMIT = 202;
const EMIT_LIMIT = 201;
const MAX_VALUE_CHARS = 8_000;
let valueWasCut = false;

// Opcodes that prove a write/DDL/open-file intent. Insert/Delete are
// deliberately absent: recursive CTEs and ORDER BY use them on
// ephemeral tables in plain SELECTs. Every real write emits OpenWrite
// (INSERT/UPDATE/DELETE ... WHERE) or Clear (DELETE without WHERE).
const WRITE_OPCODES = new Set([
  "OpenWrite",
  "Clear",
  "CreateTable",
  "CreateIndex",
  "CreateTrigger",
  "CreateView",
  "DropTable",
  "DropIndex",
  "DropTrigger",
  "DropView",
  "AlterTable",
  "Reindex",
  "Vacuum",
  "Attach",
  "Detach",
]);

function writeLine(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

function encodeValue(value: unknown): JsonValue {
  if (value instanceof Uint8Array) {
    valueWasCut = true;
    return `<blob ${value.byteLength} bytes>`;
  }
  if (typeof value === "string" && value.length > MAX_VALUE_CHARS) {
    valueWasCut = true;
    return value.slice(0, MAX_VALUE_CHARS);
  }
  if (typeof value === "bigint") {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  return String(value);
}

async function readStdinBytes(): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Uint8Array);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return all;
}

async function main(): Promise<void> {
  const all = await readStdinBytes();
  const newline = all.indexOf(0x0a);
  if (newline < 0) throw new Error("missing query header");
  const header = JSON.parse(new TextDecoder().decode(all.subarray(0, newline))) as {
    sql: string;
    timeoutMs: number;
    memoryLimitBytes?: number;
  };
  const image = all.subarray(newline + 1);

  // Announce our pid first so the parent (and tests) can verify the
  // process is really gone after a timeout or cancellation.
  writeLine({ pid: process.pid });

  let watchdog: Worker | undefined;
  try {
    watchdog = new Worker(new URL("./watchdog.ts", import.meta.url).href);
    watchdog.postMessage({
      timeoutMs: header.timeoutMs,
      memoryLimitBytes: header.memoryLimitBytes ?? QUERY_LIMITS.maxMemoryBytes,
    });
  } catch {
    watchdog = undefined;
  }

  let db: Database | undefined;
  try {
    const sql = guardStatement(header.sql);
    // SAFETY: Bun's types only declare filename constructors, but the
    // runtime accepts serialized bytes as a Uint8Array (verified
    // against bun:sqlite); the cast only widens the constructor signature.
    const DatabaseFromBytes = Database as unknown as new (
      data: Uint8Array,
      options: { readonly: true },
    ) => Database;
    db = new DatabaseFromBytes(new Uint8Array(image), { readonly: true });
    db.query("PRAGMA query_only = ON").run();
    // Temp b-trees (big GROUP BY / ORDER BY sorts) stay in memory:
    // nothing SQLite does may touch the disk (no etilqs_* spill files).
    db.query("PRAGMA temp_store = MEMORY").run();

    const explainRows = db.query(`EXPLAIN ${sql}`).all() as Array<{ opcode?: string }>;
    for (const row of explainRows) {
      const opcode = typeof row.opcode === "string" ? row.opcode : "";
      if (WRITE_OPCODES.has(opcode)) {
        throw new UmbralError(
          "query_rejected",
          `Statement would write (opcode ${opcode}); only read-only queries are allowed.`,
        );
      }
    }

    // Bounded execution: the LIMIT wrapper caps materialization at
    // 202 rows regardless of the statement's own shape (cross joins
    // included), and long strings/blobs are cut before encoding.
    const bare = sql.endsWith(";") ? sql.slice(0, -1).trimEnd() : sql;
    // The newline before the closing paren terminates any trailing
    // line comment in the caller's statement.
    const stmt = db.query(`SELECT * FROM (${bare}\n) LIMIT ${WRAPPER_LIMIT}`);
    writeLine({ columns: stmt.columnNames });
    const fetched = stmt.values() as unknown[][];
    let truncated = fetched.length > EMIT_LIMIT;
    for (const values of fetched.slice(0, EMIT_LIMIT)) {
      writeLine({ row: values.map(encodeValue) });
    }
    if (valueWasCut) truncated = true;
    writeLine({ done: true, truncated });
  } catch (err) {
    if (err instanceof UmbralError) {
      writeLine({ error: { code: err.code, message: err.message } });
    } else {
      const message = err instanceof Error ? err.message : String(err);
      const code = /readonly|attempt to write/i.test(message) ? "query_rejected" : "query_failed";
      writeLine({ error: { code, message } });
    }
  } finally {
    try {
      watchdog?.terminate();
    } catch {
      // Worker already gone.
    }
    try {
      db?.close();
    } catch {
      // Already closed.
    }
  }
}

await main();
