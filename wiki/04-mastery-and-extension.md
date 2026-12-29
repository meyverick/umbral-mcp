---
okf_version: "0.2"
type: WikiPage
title: "Mastery and Extension"
tier: master
generated: { by: "agent/docs-engineer", at: 2026-12-29T00:00:00Z }
sources: [{ id: manifest, resource: ../package.json }, { id: dependencies, resource: ../DEPENDENCIES.md }, { id: scaffold-test, resource: ../test/scaffold.test.ts }, { id: developers, resource: https://umbralmarket.com/forever/developers }]
status: draft
stale_after: 2027-12-29
---

# Mastery and Extension

> **Scaffold:** this is the master-tier placeholder. Development commands, troubleshooting matrices, and release steps will be written here only once they have been run and verified. Nothing on this page is yet a promise that a command, release, or package exists.

## What Will Live Here

- **Development commands** — install, test, type-check, lint, and live-verification steps, added once the package manifest and scripts are final and their checks pass.
- **Failure matrix** — what each error the finished server can return means, and how to recover: missing market choices, ambiguous item names, stale data, upstream failures, and rejected custom questions. Entries will mirror the implemented error codes, not the planned ones.
- **Extension points** — how to add a tool, adjust a threshold, or correct a curated vendor price or cooldown entry, once those mechanisms exist and are tested. Curated-list changes will keep the rule that every entry carries its source.
- **Release process** — publishing steps documented only when a first release has actually been made. A new npm package needs one manual first publish by the maintainer before automated publishing can be configured; this page will say so plainly rather than implying releases are automatic.

## Ground Rules for Future Additions

- A command belongs here only after it has been run successfully in this repository.
- A calculation belongs here only with a worked example that matches a test.
- A safety claim belongs here only after the guard or isolation it describes has been tested against the failure it claims to prevent.
- Data credit is never optional: anything presented from Umbral Market keeps its visible, linked credit.

## Helping Improve This Page

See [CONTRIBUTING.md](../CONTRIBUTING.md) for how to help and fund the project. Corrections that keep planned behaviour separate from verified behaviour are especially welcome while the scaffold is in place.

Data by [Umbral Market](https://umbralmarket.com/forever).
