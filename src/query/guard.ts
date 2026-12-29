// Read-only SQL guard (task 6.1): a real tokenizer over the caller's
// statement — strings, quoted/bracket/backtick identifiers and both
// comment forms — so keywords inside string literals or comments are
// harmless while the same words as code are refused. Exactly one
// SELECT (or WITH ... SELECT) statement is accepted, with at most one
// trailing semicolon. ATTACH / DETACH / PRAGMA / VACUUM /
// load_extension (including as quoted identifiers and pragma_*
// table functions) are refused wherever they appear as code. The
// child process re-checks with EXPLAIN opcodes as an independent
// second layer (see runner.ts).

import { UmbralError } from "../errors.ts";

export type TokenKind = "word" | "quotedIdent" | "string" | "number" | "punct";

export interface SqlToken {
  kind: TokenKind;
  /** Decoded text for words (raw) and quoted identifiers (unescaped content). */
  text: string;
  upper: string;
  index: number;
}

function rejected(message: string): UmbralError {
  return new UmbralError("query_rejected", message, {
    hint: "Run a single read-only SELECT (or WITH ... SELECT) against the umbral_schema tables.",
  });
}

function readQuoted(
  sql: string,
  start: number,
  close: string,
  what: string,
): { text: string; end: number } {
  let i = start + 1;
  let text = "";
  while (i < sql.length) {
    const ch = sql[i] as string;
    if (ch === close) {
      if (sql[i + 1] === close) {
        text += close;
        i += 2;
        continue;
      }
      return { text, end: i + 1 };
    }
    text += ch;
    i += 1;
  }
  throw rejected(`Unterminated ${what} in query.`);
}

/** Tokenizes SQL, skipping whitespace and both comment forms. */
export function tokenizeSql(sql: string): SqlToken[] {
  if (sql.includes("\0")) throw rejected("Query contains a NUL byte.");
  const tokens: SqlToken[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i] as string;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f") {
      i += 1;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i + 2);
      i = end < 0 ? sql.length : end;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) throw rejected("Unterminated block comment in query.");
      i = end + 2;
      continue;
    }
    if (ch === "'") {
      const scanned = readQuoted(sql, i, "'", "string literal");
      tokens.push({
        kind: "string",
        text: scanned.text,
        upper: scanned.text.toUpperCase(),
        index: i,
      });
      i = scanned.end;
      continue;
    }
    if ((ch === "x" || ch === "X") && sql[i + 1] === "'") {
      const scanned = readQuoted(sql, i + 1, "'", "blob literal");
      tokens.push({
        kind: "string",
        text: scanned.text,
        upper: scanned.text.toUpperCase(),
        index: i,
      });
      i = scanned.end;
      continue;
    }
    if (ch === '"' || ch === "`") {
      const scanned = readQuoted(sql, i, ch, "quoted identifier");
      tokens.push({
        kind: "quotedIdent",
        text: scanned.text,
        upper: scanned.text.toUpperCase(),
        index: i,
      });
      i = scanned.end;
      continue;
    }
    if (ch === "[") {
      const scanned = readQuoted(sql, i, "]", "bracketed identifier");
      tokens.push({
        kind: "quotedIdent",
        text: scanned.text,
        upper: scanned.text.toUpperCase(),
        index: i,
      });
      i = scanned.end;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_$]/.test(sql[j] as string)) j += 1;
      const text = sql.slice(i, j);
      tokens.push({ kind: "word", text, upper: text.toUpperCase(), index: i });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < sql.length && /[0-9A-Za-z._]/.test(sql[j] as string)) j += 1;
      tokens.push({
        kind: "number",
        text: sql.slice(i, j),
        upper: sql.slice(i, j).toUpperCase(),
        index: i,
      });
      i = j;
      continue;
    }
    tokens.push({ kind: "punct", text: ch, upper: ch, index: i });
    i += 1;
  }
  return tokens;
}

const FORBIDDEN_WORDS = new Set(["ATTACH", "DETACH", "PRAGMA", "VACUUM", "LOAD_EXTENSION"]);

function isForbiddenCodeToken(token: SqlToken): boolean {
  if (token.kind !== "word" && token.kind !== "quotedIdent") return false;
  if (FORBIDDEN_WORDS.has(token.upper)) return true;
  return token.upper.startsWith("PRAGMA_");
}

/**
 * Validates that `sql` is exactly one read-only SELECT (or WITH ...
 * SELECT) statement. Returns the statement cut at its terminating
 * semicolon token (if any) for execution. Throws `query_rejected`
 * otherwise — before anything runs.
 */
export function guardStatement(sql: string): string {
  const tokens = tokenizeSql(sql);
  if (tokens.length === 0) throw rejected("Query is empty.");

  // Exactly one statement: at most one semicolon, only as the last token.
  const semicolons = tokens.filter((token) => token.kind === "punct" && token.text === ";");
  if (semicolons.length > 1) {
    throw rejected("Query contains more than one statement; run a single SELECT.");
  }
  if (semicolons.length === 1 && tokens[tokens.length - 1]?.text !== ";") {
    throw rejected("Query contains a second statement after the semicolon; run a single SELECT.");
  }
  const body = semicolons.length === 1 ? tokens.slice(0, -1) : tokens;
  if (body.length === 0) throw rejected("Query is empty.");
  // Cut at the semicolon token itself: drop it and everything after
  // (trailing comments included), so wrappers never see a stray ";".
  const statement =
    semicolons.length === 1 ? sql.slice(0, (semicolons[0] as SqlToken).index).trim() : sql.trim();

  for (const token of body) {
    if (isForbiddenCodeToken(token)) {
      throw rejected(`Keyword ${token.upper} is not allowed in read-only queries.`);
    }
    // SQLite also accepts a string literal as a table name, so
    // FROM 'pragma_table_info'(...) would reach a pragma table
    // function. Refuse string literals that are exactly a pragma_*
    // name (LIKE patterns containing % remain allowed).
    if (token.kind === "string" && /^pragma_[a-z_]+$/i.test(token.text)) {
      throw rejected(`String literal '${token.text}' names a pragma table function; refused.`);
    }
  }

  const first = body[0] as SqlToken;
  if (first.kind !== "word") {
    throw rejected("Only SELECT queries are allowed.");
  }
  if (first.upper === "SELECT") return statement;
  if (first.upper !== "WITH") {
    throw rejected(`Only SELECT queries are allowed; got ${first.upper}.`);
  }

  // WITH [RECURSIVE] name [(cols)] AS [NOT] [MATERIALIZED] ( ... ) [, ...] SELECT ...
  let i = 1;
  const at = (n: number): SqlToken | undefined => body[n];
  if (at(i)?.upper === "RECURSIVE") i += 1;
  for (;;) {
    const name = at(i);
    if (!name || (name.kind !== "word" && name.kind !== "quotedIdent")) {
      throw rejected("Malformed WITH clause: expected a query name.");
    }
    i += 1;
    if (at(i)?.text === "(") {
      let depth = 0;
      let closed = false;
      while (i < body.length) {
        const token = body[i] as SqlToken;
        if (token.text === "(") depth += 1;
        if (token.text === ")") {
          depth -= 1;
          if (depth === 0) {
            closed = true;
            i += 1;
            break;
          }
        }
        i += 1;
      }
      if (!closed) throw rejected("Malformed WITH clause: unterminated column list.");
    }
    if (at(i)?.upper !== "AS") throw rejected("Malformed WITH clause: expected AS.");
    i += 1;
    if (at(i)?.upper === "NOT") i += 1;
    if (at(i)?.upper === "MATERIALIZED") i += 1;
    if (at(i)?.text !== "(")
      throw rejected("Malformed WITH clause: expected a parenthesized query.");
    let depth = 0;
    let closed = false;
    while (i < body.length) {
      const token = body[i] as SqlToken;
      if (token.text === "(") depth += 1;
      if (token.text === ")") {
        depth -= 1;
        if (depth === 0) {
          closed = true;
          i += 1;
          break;
        }
      }
      i += 1;
    }
    if (!closed) throw rejected("Malformed WITH clause: unterminated query body.");
    if (at(i)?.text === ",") {
      i += 1;
      continue;
    }
    break;
  }
  const main = at(i);
  if (main?.kind !== "word" || main?.upper !== "SELECT") {
    throw rejected(
      `WITH must lead to a SELECT; got ${main ? main.upper : "end of query"}. Data-changing statements are refused.`,
    );
  }
  return statement;
}
