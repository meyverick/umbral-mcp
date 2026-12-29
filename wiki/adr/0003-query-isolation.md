---
okf_version: "0.2"
type: ArchitectureDecisionRecord
title: "0003 — Query Isolation for Custom Questions"
tier: master
generated: { by: "agent/docs-engineer", at: 2026-12-29T22:01:06Z }
sources: [{ id: guard, resource: ../../src/query/guard.ts }, { id: child, resource: ../../src/query/child.ts }, { id: runner, resource: ../../src/query/runner.ts }, { id: watchdog, resource: ../../src/query/watchdog.ts }, { id: image, resource: ../../src/query/image.ts }, { id: schema-data, resource: ../../src/query/schema-data.ts }, { id: query-tools-test, resource: ../../test/query-tools.test.ts }]
status: stable
stale_after: 2027-12-29
---

# 0003 — Query Isolation for Custom Questions

## Context

`umbral_query` lets an assistant ask a careful read-only SQL question of one market's data —
listings, daily history, recipes and materials, vendor prices, cooldowns, and houses — beyond what
the ready-made tools answer. Caller-written SQL is powerful precisely because it is unrestricted
text, and the data it runs against is rebuilt from live snapshots, so a careless or hostile
statement must not be able to write files, change data, or hang the server. Three isolation
mechanisms were considered, and testing showed two of them do not hold on their own: a read-only
database still let `ATTACH` create a file, and a worker thread's `terminate()` left a runaway
query burning CPU, while killing a separate process stopped it (starting one costs roughly
50 ms, which is acceptable per query).

## Decision

Custom queries run behind four layers, each covering a failure the others miss:

- **A statement guard before anything runs.** The caller's SQL is tokenized for real — string
  literals, quoted and bracketed identifiers, and both comment forms are understood, so keywords
  inside strings or comments are harmless while the same words as code are refused. Exactly one
  `SELECT` (or `WITH ... SELECT`) statement is accepted, with at most one trailing semicolon.
  `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, and `load_extension` — including as quoted identifiers
  and `pragma_*` table functions — are refused wherever they appear as code.
- **A read-only in-memory image.** The chosen market's snapshots are built into an in-memory
  SQLite database, serialized to bytes, and cached per snapshot stamps; nothing is ever written
  to disk. The query child loads those bytes read-only and sets `query_only`, so the database
  itself cannot be changed through the connection, and forces SQLite's temporary storage
  in-memory (`temp_store = MEMORY`), so even large sorts and groupings spill nowhere.
- **An independent second check in the child.** The child process re-runs the guard, then
  inspects the statement's `EXPLAIN` opcodes and refuses any that prove write or file intent
  (opening a table for writing, creating or dropping objects, attaching or detaching a database),
  before a single row is read.
- **A killable child process with a watchdog.** Each query runs in its own child process, at most
  two at a time server-wide, with a 5-second timeout enforced by the parent, which kills and
  awaits the child so nothing is left behind. A watchdog on its own thread inside the child
  kills the child at the same timeout even when the child's main thread is blocked inside a
  synchronous SQLite query — and even if the parent process has already died, so an endless
  query cannot outlive the server as an orphan. The same watchdog polices memory: it polls the
  child's resident memory and, past 512 MB, fails the query as `query_failed` and kills the
  child. That duty lives in the watchdog because Bun's SQLite ignores `hard_heap_limit`
  (verified a no-op), so the database engine's own memory cap cannot be relied on. Results are
  bounded on the way back: the statement is wrapped so at most about 200 rows are ever
  materialized, strings over the cut length and blobs are shortened, and at most 200 rows and
  60,000 characters come back, with `truncated` saying when any cap cut the answer.

Anything the guard or the opcode check refuses fails as `query_rejected` before it runs; a
statement that passes the guard but fails in SQLite — or grows past the 512 MB memory limit —
fails as `query_failed`; one stopped by the timeout fails as `query_timeout`. The full table and column list this protects is the one
`umbral_schema` describes, generated from the same source as the built tables so the documented
shape cannot drift from the real one.

## Alternatives Considered

**Read-only alone.** Rejected: opening the database read-only does not stop `ATTACH`, which a
tested query used to create a file on disk. Read-only is a useful layer here, never the whole
answer.

**A worker thread terminated on timeout.** Rejected: terminating the worker left a runaway query
using CPU, because a synchronous SQLite call cannot be interrupted from another thread. Only
killing the whole process reliably stops it, and a thread-based watchdog still fires while the
main thread is blocked.

**Running the query in the server process.** Rejected: a blocked synchronous query would freeze
every other tool call for its duration, timeout or not.

**A custom filter language instead of SQL.** Rejected: a bespoke mini-language is a much weaker
guard than refusing everything except a single guarded `SELECT`, and it would not answer the
arbitrary questions this tool exists for.

## Consequences

- A custom question can read one market's data any way a single `SELECT` can express, and cannot
  write, attach, or persist anything — including through tricks the guard's tokenizer exists to
  catch (keywords smuggled as quoted identifiers, `pragma_*` functions, or a second statement
  after a semicolon).
- Each query pays a child-process start (roughly 50 ms) and waits its turn when two are already
  running; a query that grows past 512 MB is killed and fails rather than crowding out the
  server; long or huge answers come back cut at 200 rows / 60,000 characters with `truncated`
  set, never as an unbounded dump.
- The guard, the opcode check, read-only loading, and the killable child must stay in step: if
  the statement rules ever change, both checks in `src/query/guard.ts` and
  `src/query/child.ts` change together, with `test/query-tools.test.ts` proving the seams.
