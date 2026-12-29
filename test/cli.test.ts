import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseConfig } from "../src/config.ts";
import { HELP_TEXT, SERVER_NAME, VERSION } from "../src/main.ts";
import { TOOL_NAMES } from "../src/server.ts";

const ENTRYPOINT = join(import.meta.dir, "..", "src", "main.ts");

describe("CLI", () => {
  test("reports the server name and a version-shaped version", () => {
    expect(SERVER_NAME).toBe("umbral");
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(HELP_TEXT).toContain(`umbral-mcp v${VERSION}`);
  });

  test("help explains the three market variables and flags", () => {
    expect(HELP_TEXT).toContain("UMBRAL_REGION");
    expect(HELP_TEXT).toContain("UMBRAL_REALM");
    expect(HELP_TEXT).toContain("UMBRAL_FACTION");
    expect(HELP_TEXT).toContain("pve is the alias for normal");
    expect(HELP_TEXT).toContain("umbral_houses");
    expect(HELP_TEXT).toContain("umbral_recipes");
  });

  test("help names exactly the tools the server registers", () => {
    const named = [...new Set(HELP_TEXT.match(/umbral_[a-z_]+/g) ?? [])].sort();
    expect(named).toEqual([...TOOL_NAMES].sort());
  });

  test("no arguments parse as a launchable config with an empty market", () => {
    const parsed = parseConfig([], {});
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market).toEqual({});
    }
  });

  test("valid market flags parse as launchable config", () => {
    const parsed = parseConfig(["--region", "eu", "--realm", "pve", "--faction", "neutral"], {});
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market).toEqual({ region: "eu", realm: "normal", faction: "neutral" });
    }
  });

  test("entrypoint answers --version on stdout with exit 0", () => {
    const proc = Bun.spawnSync([process.execPath, ENTRYPOINT, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toBe(`${VERSION}\n`);
    expect(proc.stderr.toString()).toBe("");
  });

  test("entrypoint answers --help on stdout with exit 0", () => {
    const proc = Bun.spawnSync([process.execPath, ENTRYPOINT, "--help"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toBe(HELP_TEXT);
    expect(proc.stderr.toString()).toBe("");
  });

  test("entrypoint answers --help even with invalid market env", () => {
    const proc = Bun.spawnSync([process.execPath, ENTRYPOINT, "--help"], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, UMBRAL_REGION: "bogus", UMBRAL_REALM: "bogus" },
    });
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toBe(HELP_TEXT);
    expect(proc.stderr.toString()).toBe("");
  });
});
