import { describe, expect, test } from "bun:test";
import { MAX_RESULT_CHARS, toErrorResult, toOkResult, UmbralError } from "../src/errors.ts";

describe("structured MCP errors", () => {
  test("UmbralError serializes to {error:{code,message,status?,hint?}}", () => {
    const result = toErrorResult(
      new UmbralError("not_found", "unknown item", { status: 404, hint: "use umbral_search" }),
    );
    expect(result.isError).toBe(true);
    const parsed = JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
    expect(parsed).toEqual({
      error: { code: "not_found", message: "unknown item", status: 404, hint: "use umbral_search" },
    });
  });

  test("optional fields are omitted, not null", () => {
    const result = toErrorResult(new UmbralError("validation", "bad limit"));
    const parsed = JSON.parse(result.content[0]?.text ?? "{}") as {
      error: Record<string, unknown>;
    };
    expect(Object.keys(parsed.error).sort()).toEqual(["code", "message"]);
  });

  test("unknown failures become a generic upstream error without leaking detail", () => {
    const result = toErrorResult(new Error("SECRET_TOKEN_FROM_LOWER_LAYER"));
    const text = result.content[0]?.text ?? "";
    expect(text).not.toContain("SECRET_TOKEN_FROM_LOWER_LAYER");
    const parsed = JSON.parse(text) as { error: { code: string } };
    expect(parsed.error.code).toBe("upstream");
  });

  test("ambiguity candidates stay programmatic and out of the wire payload", () => {
    const err = new UmbralError("ambiguous_item", "matches two items", {
      candidates: [{ id: 1, name: "Twin Blade", quality: 3, url: "https://x/1" }],
    });
    const text = toErrorResult(err).content[0]?.text ?? "";
    expect(text).not.toContain("candidates");
    expect(err.candidates).toHaveLength(1);
  });

  test("toOkResult refuses payloads over the wire cap, counting escape expansion", () => {
    const data = { blob: '"'.repeat(40_000) };
    const encodedLength = JSON.stringify(data).length;
    expect(encodedLength).toBeGreaterThan(MAX_RESULT_CHARS);
    let caught: unknown;
    try {
      toOkResult(data);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(UmbralError);
    const umbralErr = caught as UmbralError;
    expect(umbralErr.code).toBe("validation");
    expect(umbralErr.message).toContain(String(encodedLength));
    expect(umbralErr.message.length).toBeLessThan(300);
  });

  test("toErrorResult bounds a long escaped message, preserving code/status/hint", () => {
    const repeated = '"\\'.repeat(60_000);
    const message = `${repeated}tail`;
    const result = toErrorResult(
      new UmbralError("upstream", message, { status: 502, hint: "retry later" }),
    );
    const text = result.content[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const parsed = JSON.parse(text) as {
      error: { code: string; message: string; status: number; hint: string };
    };
    expect(parsed.error.code).toBe("upstream");
    expect(parsed.error.status).toBe(502);
    expect(parsed.error.hint).toBe("retry later");
    expect(parsed.error.message.startsWith('"\\"\\')).toBe(true);
    expect(parsed.error.message.endsWith("[truncated]")).toBe(true);
  });

  test("toErrorResult bounds a long hint while keeping the normal message intact", () => {
    const result = toErrorResult(
      new UmbralError("rate_limit", "slow down", { status: 429, hint: "h".repeat(80_000) }),
    );
    const text = result.content[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const parsed = JSON.parse(text) as {
      error: { code: string; message: string; status: number; hint: string };
    };
    expect(parsed.error.message).toBe("slow down");
    expect(parsed.error.code).toBe("rate_limit");
    expect(parsed.error.status).toBe(429);
    expect(parsed.error.hint.length).toBeLessThan(80_000);
    expect(parsed.error.hint.endsWith("[truncated]")).toBe(true);
  });

  test("success results are plain JSON text without isError", () => {
    const result = toOkResult({ ok: true });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toEqual({ ok: true });
  });
});
