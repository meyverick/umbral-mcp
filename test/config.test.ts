import { describe, expect, test } from "bun:test";
import { HELP_TEXT, parseConfig } from "../src/config.ts";
import { VERSION } from "../src/version.ts";

describe("parseConfig help and version", () => {
  test("--help needs no configuration and explains the market variables", () => {
    const parsed = parseConfig(["--help"], {});
    expect(parsed.kind).toBe("help");
    if (parsed.kind === "help") {
      expect(parsed.text).toContain(`umbral-mcp v${VERSION}`);
      expect(parsed.text).toContain("UMBRAL_REGION");
      expect(parsed.text).toContain("UMBRAL_REALM");
      expect(parsed.text).toContain("UMBRAL_FACTION");
      expect(parsed.text).toContain("--region");
      expect(parsed.text).toContain("--realm");
      expect(parsed.text).toContain("--faction");
      expect(parsed.text).toContain("neutral is the Blackwater");
      expect(parsed.text).toContain("never guessed");
    }
    expect(HELP_TEXT).toContain(`umbral-mcp v${VERSION}`);
  });

  test("--help and --version ignore invalid configured values", () => {
    const env = { UMBRAL_REGION: "moon", UMBRAL_REALM: "x", UMBRAL_FACTION: "y" };
    expect(parseConfig(["--help"], env).kind).toBe("help");
    expect(parseConfig(["-h"], env).kind).toBe("help");
    const version = parseConfig(["--version"], env);
    expect(version.kind).toBe("version");
    if (version.kind === "version") expect(version.text).toBe(`${VERSION}\n`);
    expect(parseConfig(["-v"], env).kind).toBe("version");
    expect(parseConfig(["--help", "--region", "bogus"], env).kind).toBe("help");
  });
});

describe("parseConfig market resolution", () => {
  test("environment provides the defaults, case and space normalized", () => {
    const parsed = parseConfig([], {
      UMBRAL_REGION: " US ",
      UMBRAL_REALM: "PvP",
      UMBRAL_FACTION: "Neutral",
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market).toEqual({ region: "us", realm: "pvp", faction: "neutral" });
      expect(parsed.config.marketIssues).toEqual([]);
    }
  });

  test("valid arguments override the environment, pve aliases to normal", () => {
    const parsed = parseConfig(["--region", "eu", "--realm", "pve", "--faction", "alliance"], {
      UMBRAL_REGION: "us",
      UMBRAL_REALM: "rp",
      UMBRAL_FACTION: "horde",
    });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market).toEqual({
        region: "eu",
        realm: "normal",
        faction: "alliance",
      });
    }
  });

  test("valid arguments override even an invalid environment", () => {
    const parsed = parseConfig(["--region", "us"], { UMBRAL_REGION: "moon" });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market.region).toBe("us");
      expect(parsed.config.marketIssues).toEqual([]);
    }
  });

  test("invalid environment values do not prevent launch but are recorded", () => {
    const parsed = parseConfig([], { UMBRAL_REGION: "moon", UMBRAL_FACTION: "horde" });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market.region).toBeUndefined();
      expect(parsed.config.market.faction).toBe("horde");
      expect(parsed.config.marketIssues).toHaveLength(1);
      const issue = parsed.config.marketIssues[0];
      expect(issue?.dimension).toBe("region");
      expect(issue?.source).toBe("env");
      expect(issue?.message).toContain("UMBRAL_REGION");
      expect(issue?.message).toContain("moon");
    }
  });

  test("invalid flag values are recorded against the flag, not the env", () => {
    const parsed = parseConfig(["--faction", "both"], { UMBRAL_FACTION: "horde" });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market.faction).toBeUndefined();
      expect(parsed.config.marketIssues[0]?.source).toBe("flag");
      expect(parsed.config.marketIssues[0]?.message).toContain("--faction");
    }
  });

  test("blank values count as absent", () => {
    const parsed = parseConfig(["--region", "  "], { UMBRAL_REGION: " ", UMBRAL_REALM: "rp" });
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market).toEqual({ realm: "rp" });
      expect(parsed.config.marketIssues).toEqual([]);
    }
  });

  test("no configuration at all launches with an empty market", () => {
    const parsed = parseConfig([], {});
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") {
      expect(parsed.config.market).toEqual({});
      expect(parsed.config.marketIssues).toEqual([]);
    }
  });

  test("unknown arguments and missing flag values are errors naming --help", () => {
    const unknown = parseConfig(["--bogus"], {});
    expect(unknown.kind).toBe("error");
    if (unknown.kind === "error") expect(unknown.message).toContain("--help");

    const missingValue = parseConfig(["--region"], {});
    expect(missingValue.kind).toBe("error");
    if (missingValue.kind === "error") expect(missingValue.message).toContain("--help");
  });
});
