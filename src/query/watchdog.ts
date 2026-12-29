// Watchdog worker for the query child process: runs on its own
// thread, so it still fires when the main thread is blocked inside a
// synchronous SQLite query. Two duties:
//   1. Timeout: kill the child process (same pid) at the timeout even
//      if the parent process has died (server exit / stdin EOF), so
//      no orphaned endless query is left burning CPU.
//   2. Memory: poll RSS every 25ms; above the limit, write the
//      query_failed error line synchronously to stdout and SIGKILL
//      the child. (Bun's hard_heap_limit pragma is a no-op — verified
//      — so enforcement lives here instead.)
// The child terminates this worker when it finishes normally.

import { writeSync } from "node:fs";

let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;

function killSelf(): void {
  try {
    process.kill(process.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

addEventListener("message", (event: MessageEvent) => {
  const data = event.data as { timeoutMs?: number; memoryLimitBytes?: number };
  const timeoutMs = data.timeoutMs ?? 4500;
  const memoryLimitBytes = data.memoryLimitBytes ?? 512 * 1024 * 1024;
  timeoutTimer = setTimeout(killSelf, timeoutMs);
  pollTimer = setInterval(() => {
    if (process.memoryUsage().rss > memoryLimitBytes) {
      const limitMb = Math.round(memoryLimitBytes / 1024 / 1024);
      try {
        writeSync(
          1,
          `${JSON.stringify({
            error: {
              code: "query_failed",
              message: `query used more than ${limitMb} MB of memory`,
            },
          })}\n`,
        );
      } catch {
        // Stdout already closed; the kill below still applies.
      }
      killSelf();
    }
  }, 25);
});

addEventListener("messageerror", () => {
  if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
  if (pollTimer !== undefined) clearInterval(pollTimer);
});
