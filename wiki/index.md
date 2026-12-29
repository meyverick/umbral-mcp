---
okf_version: "0.2"
type: WikiPage
title: "Umbral MCP Wiki"
tier: beginner
generated: { by: "agent/docs-engineer", at: 2026-12-29T00:00:00Z }
sources: [{ id: manifest, resource: ../package.json }, { id: readme, resource: ../README.md }, { id: developers, resource: https://umbralmarket.com/forever/developers }]
status: draft
stale_after: 2027-12-29
---

# Umbral MCP Wiki

Documentation for Umbral MCP, a helper being built to give AI assistants World of Warcraft: Forever auction house data from [Umbral Market](https://umbralmarket.com/forever): current listings, price histories, recipes, and ready-made crafting and market answers.

> **Scaffold status (2026-12-29):** this wiki is a documentation scaffold drafted while the server is being built. Each page reserves its place in the curriculum and describes what it will cover. Step-by-step setup, tool-by-tool guides, worked examples, and troubleshooting detail will be written only once the behaviour they describe is verified against a working server and its tests. Nothing here should be read as a finished manual, a published release, or a verified formula.

## Curriculum Map

Work down the tiers and stop when your question is answered.

| Tier | Page | What you will get |
| --- | --- | --- |
| Beginner | [01-getting-started](01-getting-started.md) | What the helper is for, what you need before you start, and how choosing a market works |
| Practitioner | [02-guides-and-workflows](02-guides-and-workflows.md) | The eight raw data tools: what each answers, its arguments, and how to read its results |
| Advanced | [03-architecture-and-internals](03-architecture-and-internals.md) | The planned shape of the program: how it reads Umbral Market politely, remembers data in memory, and keeps answers honest |
| Master | [04-mastery-and-extension](04-mastery-and-extension.md) | Development, troubleshooting, and extension guidance, to be completed once verified |

## Decisions on Record

- [0001 — Standalone TypeScript Package on Bun](adr/0001-standalone-typescript-package-on-bun.md)

Further decision records — for example on pricing rules and on query isolation — are reserved for later, once the behaviour they record is implemented and tested.

## Data and Credit

Data by [Umbral Market](https://umbralmarket.com/forever). Results are designed to credit Umbral Market with a link, name the market they describe, and show when the data was published.

## Helping and Funding

See [CONTRIBUTING.md](../CONTRIBUTING.md) for how to help and fund the project, and [DEPENDENCIES.md](../DEPENDENCIES.md) for the dependency funding ledger.
