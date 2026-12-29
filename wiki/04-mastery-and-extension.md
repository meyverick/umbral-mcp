---
okf_version: "0.2"
type: WikiPage
title: "Mastery and Extension"
tier: master
generated: { by: "agent/docs-engineer", at: 2026-12-29T23:23:04Z }
sources: [{ id: manifest, resource: ../package.json }, { id: dependencies, resource: ../DEPENDENCIES.md }, { id: cli-test, resource: ../test/cli.test.ts }, { id: developers, resource: https://umbralmarket.com/forever/developers }]
status: stable
stale_after: 2027-12-29
---

# Mastery and Extension

## Development Commands

From the package root:

| Command | What it does |
| --- | --- |
| `bun install` | Install dependencies |
| `bun src/main.ts` | Run the server over stdio (the same entrypoint `bun run start` uses) |
| `bun test` | Run the unit and offline integration suite |
| `bun run typecheck` | Type-check with `tsc --noEmit` |
| `bun run lint` | Biome format and lint check |
| `bun run format` | Biome check with fixes applied |
| `bash scripts/check.sh [--quick]` | The package gate: format/lint/types, tests, docs and asset topology, bundle build, and CLI/MCP handshake smoke (slots 1–4 and 6; slot 5, the clean-clone sandbox, is root-owned). `--quick` runs slots 1–3 only. From the workshop root, `bash scripts/check.sh --package umbral-mcp` runs the same gate in its scoped lane. |
| `bun run live` | Live smoke check: one logical request per endpoint against the real Umbral Market through the real client, parsers, store, and tool handlers; prints only status and timing lines, writes nothing to disk, and exits non-zero on any failure. It is not part of the gate or the test suite. Market defaults follow `UMBRAL_REGION` / `UMBRAL_REALM` / `UMBRAL_FACTION` (default eu / normal / alliance). |

The CLI surface itself (flags, help, version, and launch behaviour) is covered by `test/cli.test.ts`.

## Adding a Tool

1. Add `src/tools/<name>.ts` exporting a `ToolDef`: a zod argument schema, a JSON Schema describing the same arguments, a plain description, and a handler that validates through the shared helpers and fails only with structured `UmbralError` results — never a guessed value.
2. Register it in `src/server.ts` alongside the existing tools. Handlers stay thin: fetching and validation belong to the upstream client, parsers, and snapshot store; arithmetic belongs in `src/analysis/` as pure functions.
3. Reuse the shared rules instead of re-inventing them: market resolution and item resolution in `src/tools/shared.ts` and `src/resolve.ts`, money pairs in `src/tools/shared.ts`, paging in `src/format.ts`, signed money pairs and multi-section paging in `src/tools/analysis-shared.ts`, and the attribution/freshness metadata every result carries.
4. Add tests with the synthetic fixtures in `test/` (offline, no captured live data), document the tool in [Guides and Workflows](02-guides-and-workflows.md) with every argument, and run the gate.

## Changing a Threshold or a Rule

Defaults live in one place each: price basis, auction cuts, and the thin-market defaults (`DEFAULT_MIN_SOLD_PER_DAY`, `DEFAULT_MIN_LISTED_DAYS`, `LISTED_WINDOW_DAYS`) in `src/analysis/fees.ts` (the rules that apply them live in `src/analysis/thin.ts`); the deals discount default (30) in `src/tools/deals.ts`; the trend window default and bounds (7, 6 to 45) in `src/tools/trends.ts`; the 14-day usual-price window and the trend 3-day ends in `src/analysis/market-signals.ts`; and the rules themselves in the [pricing decision record](adr/0002-pricing-rules.md). Change the code, update the worked numbers and tests that pin the rule, update the guides page, and amend the decision record if the rule itself changes. Query limits live in `src/query/schema-data.ts` (`QUERY_LIMITS`) and are enforced across `guard.ts`, `child.ts`, and `runner.ts` — change them together, with the [query isolation decision record](adr/0003-query-isolation.md) updated to match.

## Correcting a Vendor Price or a Cooldown

Both curated lists sit in `src/data/` with a source and check date on every entry: vendor prices in `vendor.ts`, cooldowns in `cooldowns.ts`. To correct an entry, change the value there (keeping its source honest), then re-verify:

```sh
bun scripts/verify-curated.ts
```

This maintainer script is not shipped and never runs in tests. It paces its requests, makes one `/recipes` request per run, and checks every vendor entry against Blizzard static item data (id, English name, and bundle price/quantity; Forever namespace first) and every cooldown entry against the live Umbral `/recipes` list. It needs Blizzard app credentials in `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET`; the token stays in memory only and is never printed. It exits non-zero when any check fails — fix the entry, not the check.

## Failure Matrix

Every failure is a structured MCP error whose text is JSON shaped as `{ "error": { "code", "message", "status"?, "hint"? } }`. What each code means and what to do:

| Code | Meaning | Move |
| --- | --- | --- |
| `validation` | A bad argument, an out-of-range value, or an invalid configured market value; also a result that cannot fit the 60,000-character cap | Fix the named argument (the message lists supported values). For an oversized result, narrow filters or page with `next_offset`. |
| `market_not_set` | A needed region, realm, or faction is absent from arguments, flags, and environment | Pass the argument, or set `--region` / `--realm` / `--faction` or `UMBRAL_REGION` / `UMBRAL_REALM` / `UMBRAL_FACTION`. Nothing is guessed. |
| `not_found` | No such item, house, or recipe (also an empty realm type) | Search with `umbral_search`, list houses with `umbral_houses`, or find recipes with `umbral_recipes`. |
| `ambiguous_item` | A name matched several items, or only partial matches | Use an exact id or one candidate's exact name from the error's list. |
| `rate_limit` | Umbral Market asked the server to slow down; any stated wait is honoured. After a long HTTP 429, further calls to that same endpoint fail at once with the remaining wait — without contacting Umbral Market — until it elapses (capped at 1 hour) | Wait the stated remaining time, then ask again; repeating the call early only returns the same remaining wait. |
| `upstream` | The service answered badly, changed shape, or a house response lacked a valid id | Retry shortly; if it persists, the upstream format may have changed — report it with the market and publish time. |
| `timeout` | Reading the service took too long (a 30-second request timeout is retried once under a tighter 25-second deadline) | Retry; repeated timeouts usually mean the service is struggling. |
| `network` | The service could not be reached at all | Check connectivity, then retry. |
| `query_rejected` | A custom question was refused before running: not a single read-only `SELECT`, or a forbidden keyword/opcode | Run one `SELECT` (or `WITH ... SELECT`) against the `umbral_schema` tables; keep file/database commands out entirely. |
| `query_failed` | The statement passed the guard but failed while reading, or grew past the 512 MB memory limit | Fix the SQL error the message names (usually a column), or simplify the question. |
| `query_timeout` | The query exceeded 5 seconds and was stopped | Narrow the filters or aggregate in SQL instead of returning more rows. |

Staleness is not an error: results carry `published_at` and `stale` (true past 3 hours, or when no publish time was reported), so judge freshness from the result itself.

## Release Process

The package is at version 0.1.0 and is not published to npm yet; its public repository exists but is empty until the first push. The first publish of a new npm package must be done once by hand by the maintainer — automated publishing (trusted publishing from CI) can only be configured after that first manual publish exists. Until then, `bunx umbral-mcp` does not resolve, and running from a checkout (`bun src/main.ts`) is the supported path. Before any release: run the full package gate (not `--quick`), run `bun run live`, update `CHANGELOG.md`, and keep the README a non-technical spotlight with no commands in it.

## Ground Rules

- A command belongs here only after it has been run successfully in this repository.
- A calculation belongs here only with a worked example that matches a test.
- A safety claim belongs here only after the guard or isolation it describes has been tested against the failure it claims to prevent.
- Data credit is never optional: anything presented from Umbral Market keeps its visible, linked credit.

## Helping Improve This Page

See [CONTRIBUTING.md](../CONTRIBUTING.md) for how to help and fund the project. Corrections backed by a test or a gate run are especially welcome.

Data by [Umbral Market](https://umbralmarket.com/forever).
