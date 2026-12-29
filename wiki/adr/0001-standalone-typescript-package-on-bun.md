---
okf_version: "0.2"
type: ArchitectureDecisionRecord
title: "0001 — Standalone TypeScript Package on Bun"
tier: master
generated: { by: "agent/docs-engineer", at: 2026-12-29T00:00:00Z }
sources: [{ id: manifest, resource: ../../package.json }, { id: readme, resource: ../../README.md }, { id: developers, resource: https://umbralmarket.com/forever/developers }]
status: stable
stale_after: 2027-12-29
---

# 0001 — Standalone TypeScript Package on Bun

## Context

Umbral Market publishes World of Warcraft: Forever auction house data through a free service, but one market is far too large for an assistant to read directly, and the existing market servers expose only part of the data. The design for this workspace therefore calls for one complete server covering raw data, ready-made analysis, and careful custom questions, following the conventions of the three sibling servers already in this workspace.

New deliverables in this workspace now live as independent repositories on a shelf under `packages/`, discovered dynamically without a per-package catalog in the root. Existing module submodules and reference submodules stay where they are.

## Decision

- Build Umbral MCP as a standalone repository at `packages/umbral-mcp`, with its own manifest at its own Git root — no new submodule, gitlink, or root catalog entry. Removing the checkout removes the package from discovery without touching workshop files.
- Write it in TypeScript on Bun, like the sibling servers, using the same package conventions: an `umbral` bin running from source, package-owned checks, progressive wiki tiers, and the shared funding ledger files.
- Keep the runtime dependency footprint the same shape as the siblings — the MCP SDK and zod — with the database engine built into Bun rather than added as a dependency. The landed manifest matches that footprint exactly; the dependency and funding ledgers in this package were copied from the sibling convention and still need a funding-gate regeneration pass to confirm their hash here, rather than being treated as generated output.

## Consequences

- The package releases, versions, and documents independently of the workspace root, like its siblings.
- A fresh recursive clone of the workshop remains valid without this checkout; working on Umbral MCP requires setting up `packages/umbral-mcp` separately, and the workspace wiki will document that step.
- One toolchain serves all four servers, at the cost of not using a second language such as Rust for this one.
- Implementation is still in progress: this record settles the placement and stack decisions from the design, but no behaviour, package publication, or formula is claimed here. Pricing-rule and query-isolation decisions will get their own records once implemented and tested.
