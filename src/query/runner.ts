// Parent-side query runner: spawns the child process per query with
// the serialized image on stdin, enforces the 5-second kill timeout,
// at most 2 concurrent children (others wait; cancellation removes
// waiters and kills runners), and bounds what it reads from the
// child's stdout. A timed-out or cancelled child is killed and
// awaited, so no process is left behind.

import { fileURLToPath } from "node:url";

import { UmbralError } from "../errors.ts";
import { ToolCancelledError } from "../tools/register.ts";
import { QUERY_LIMITS } from "./schema-data.ts";

export interface QueryOutcome {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
  pid?: number;
}

export interface RunOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onChildPid?: (pid: number) => void;
}

const MAX_CHILD_OUTPUT_BYTES = 2_000_000;
const CHILD_PATH = fileURLToPath(new URL("./child.ts", import.meta.url));

interface Waiter {
  resolve: () => void;
  reject: (err: unknown) => void;
  options: RunOptions;
  settled: boolean;
}

export class QueryRunner {
  private activeCount = 0;
  private readonly waiters: Waiter[] = [];

  constructor(
    private readonly defaultTimeoutMs: number = QUERY_LIMITS.timeoutMs,
    private readonly maxConcurrent: number = QUERY_LIMITS.maxConcurrent,
  ) {}

  private acquire(options: RunOptions): Promise<() => void> {
    if (options.signal?.aborted) return Promise.reject(new ToolCancelledError());
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount += 1;
      return Promise.resolve(() => this.release());
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: () => resolve(() => this.release()),
        reject,
        options,
        settled: false,
      };
      this.waiters.push(waiter);
      options.signal?.addEventListener(
        "abort",
        () => {
          if (waiter.settled) return;
          waiter.settled = true;
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new ToolCancelledError());
        },
        { once: true },
      );
    });
  }

  private release(): void {
    this.activeCount -= 1;
    while (this.waiters.length > 0 && this.activeCount < this.maxConcurrent) {
      const next = this.waiters.shift() as Waiter;
      if (next.settled) continue;
      if (next.options.signal?.aborted) {
        next.settled = true;
        next.reject(new ToolCancelledError());
        continue;
      }
      next.settled = true;
      this.activeCount += 1;
      next.resolve();
    }
  }

  async run(image: Uint8Array, sql: string, options: RunOptions = {}): Promise<QueryOutcome> {
    const release = await this.acquire(options);
    try {
      return await this.execute(image, sql, options);
    } finally {
      release();
    }
  }

  private async execute(
    image: Uint8Array,
    sql: string,
    options: RunOptions,
  ): Promise<QueryOutcome> {
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const proc = Bun.spawn([process.execPath, CHILD_PATH], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    // Drain stderr so a chatty child cannot block on a full pipe.
    void (async () => {
      try {
        const reader = (proc.stderr as ReadableStream<Uint8Array>).getReader();
        for (;;) {
          const { done } = await reader.read();
          if (done) break;
        }
      } catch {
        // Stream closed with the process.
      }
    })();

    let settled = false;
    let killReason: "timeout" | "abort" | "bytes" | null = null;
    const killChild = (reason: NonNullable<typeof killReason>): void => {
      if (settled || killReason) return;
      killReason = reason;
      try {
        proc.kill();
      } catch {
        // Already exited.
      }
    };
    const timer = setTimeout(() => killChild("timeout"), timeoutMs);
    const onAbort = (): void => killChild("abort");
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const header = `${JSON.stringify({ sql, timeoutMs, memoryLimitBytes: QUERY_LIMITS.maxMemoryBytes })}\n`;
      proc.stdin.write(header);
      proc.stdin.write(image);
      proc.stdin.end();

      const columns: string[] = [];
      const rows: unknown[][] = [];
      let truncated = false;
      let pid: number | undefined;
      let childError: { code: string; message: string } | undefined;
      let sawDone = false;

      const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let bytesRead = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytesRead += value.byteLength;
        if (bytesRead > MAX_CHILD_OUTPUT_BYTES) {
          truncated = true;
          killChild("bytes");
          break;
        }
        if (killReason) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.length > 0) {
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(line) as Record<string, unknown>;
            } catch {
              parsed = {};
            }
            if (typeof parsed.pid === "number") {
              pid = parsed.pid;
              options.onChildPid?.(pid);
            } else if (Array.isArray(parsed.columns)) {
              columns.push(...(parsed.columns as string[]));
            } else if (Array.isArray(parsed.row)) {
              rows.push(parsed.row as unknown[]);
            } else if (parsed.done === true) {
              sawDone = true;
              if (parsed.truncated === true) truncated = true;
            } else if (parsed.error && typeof parsed.error === "object") {
              childError = parsed.error as { code: string; message: string };
            }
          }
          newline = buffer.indexOf("\n");
        }
        if (sawDone || childError) break;
      }

      try {
        await proc.exited;
      } catch {
        // Exit status is handled below via killReason/sawDone.
      }

      if (killReason === "timeout") {
        throw new UmbralError(
          "query_timeout",
          `Query exceeded the ${timeoutMs}ms limit and was stopped.`,
        );
      }
      if (killReason === "abort" || options.signal?.aborted) {
        throw new ToolCancelledError();
      }
      if (childError) {
        const code =
          childError.code === "query_rejected" || childError.code === "query_failed"
            ? childError.code
            : "query_failed";
        throw new UmbralError(code, childError.message);
      }
      if (!sawDone && killReason !== "bytes") {
        throw new UmbralError(
          "query_failed",
          `Query child exited without a result (exit ${proc.exitCode ?? "unknown"}).`,
        );
      }
      return { columns, rows, truncated, pid };
    } finally {
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      try {
        if (proc.exitCode === null) proc.kill();
      } catch {
        // Already exited.
      }
    }
  }
}

/** Shared runner enforcing at most 2 concurrent children server-wide. */
export const queryRunner = new QueryRunner();
