#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { HELP_TEXT, parseConfig } from "./config.ts";
import { createServer } from "./server.ts";
import { SnapshotStore } from "./store.ts";
import { UmbralUpstream } from "./upstream.ts";
import { SERVER_NAME, VERSION } from "./version.ts";

export { HELP_TEXT, SERVER_NAME, VERSION };

async function main(): Promise<void> {
  const parsed = parseConfig(process.argv.slice(2), process.env);

  if (parsed.kind === "help" || parsed.kind === "version") {
    process.stdout.write(parsed.text);
    return;
  }
  if (parsed.kind === "error") {
    console.error(parsed.message);
    process.exit(1);
  }

  const client = new UmbralUpstream();
  const store = new SnapshotStore({ client });
  const server = createServer({ config: parsed.config, store, client });
  const transport = new StdioServerTransport();
  // The client closing its input ends the process, even with a request
  // in flight or data cached: nothing may outlive the session. The SDK
  // transport subscribes to stdin data/error, not end, so listen for
  // stdin EOF explicitly as well as the transport close callback.
  const exitOnEof = (): void => {
    process.exit(0);
  };
  transport.onclose = exitOnEof;
  process.stdin.once("end", exitOnEof);
  process.stdin.once("close", exitOnEof);
  await server.connect(transport);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
