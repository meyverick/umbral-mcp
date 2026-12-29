---
okf_version: "0.2"
type: WikiPage
title: "Architecture and Internals"
tier: advanced
generated: { by: "agent/docs-engineer", at: 2026-12-29T00:00:00Z }
sources: [{ id: developers, resource: https://umbralmarket.com/forever/developers }, { id: auction-houses, resource: https://umbralmarket.com/forever/auction-houses }, { id: manifest, resource: ../package.json }, { id: adr-0001, resource: adr/0001-standalone-typescript-package-on-bun.md }]
status: draft
stale_after: 2027-12-29
---

# Architecture and Internals

> **Scaffold:** this page records the planned architecture while the implementation is being built. It is not a map of finished source files. Sections will be rewritten against the real code and tests as each part lands; anything not yet verified is described as planned.

## Planned Shape

The design splits the program into small single-purpose parts:

- **Registration only at the edge.** The entrypoint is planned to register tools and hand each call to a handler; handlers for raw data, ready-made analysis, and custom questions stay separate.
- **Upstream reading in one place.** Fetching from Umbral Market — identification, compression, request limits, shared in-flight downloads, retries, and error reporting — is planned to live behind one client so every tool reads the service the same polite way.
- **Validation before calculation.** Downloaded responses are planned to be checked field by field. If Umbral Market changes its format, the helper is designed to fail with a clear upstream error instead of computing with wrong values.
- **Snapshots in memory.** Listings, histories, and recipes are planned to be held in memory per market, refreshed when Umbral Market publishes newer data rather than on a blind timer, and never written to disk. A small cap on how many markets are held at once keeps memory bounded.
- **Pure calculations.** Crafting costs, profit, deals, and trends are planned as pure functions over validated snapshots, so their rules can be tested directly and explained exactly.
- **Curated lists with sources.** The two small built-in lists the API lacks — vendor prices and crafting cooldowns — are planned to carry a source for every entry, with a maintainer check that is not shipped to users.
- **Money as whole copper.** Calculations are planned in integer copper end to end, with readable gold-silver-copper text added only when a result is presented.

## Custom Questions, Safely

The read-only custom-question feature is planned to run in a separate, killable process over a read-only copy of one market's data, behind a guard that accepts a single reading statement and refuses anything that could create, change, or open a file. The full isolation rationale will be recorded in its own decision record once the implementation is tested; until then, this page deliberately avoids arguing safety from the design alone.

## Reliability Intentions

- **Keyless and identified.** Requests are planned to be plain reads with no account, identifying the tool by name as Umbral Market's terms ask.
- **Polite by construction.** Caching follows publish times, identical concurrent questions share one download, and limits respect the service's stated rates.
- **Clear failures.** Missing market choices, ambiguous item names, unknown items, oversized requests, and upstream problems are planned to be distinct, explainable errors — never silent guesses.

## Reserved for Later

- The request-by-request flow, once implemented and tested end to end.
- The exact pricing rules, thresholds, and fee handling, documented with worked examples checked against tests.
- Performance notes backed by measurements, rather than expectations.
- Decision records for pricing rules and for query isolation, once those behaviours are verified.
