---
okf_version: "0.2"
type: WikiPage
title: "Getting Started"
tier: beginner
generated: { by: "agent/docs-engineer", at: 2026-12-29T00:00:00Z }
sources: [{ id: manifest, resource: ../package.json }, { id: forever-home, resource: https://umbralmarket.com/forever }, { id: developers, resource: https://umbralmarket.com/forever/developers }]
status: draft
stale_after: 2027-12-29
---

# Getting Started

> **Scaffold:** this page reserves the beginner tier while the server is being built. Install and launch steps will be added only once they are verified against a working build. The concepts below describe the intended experience, not a finished setup guide.

## The Idea in One Minute

Umbral MCP is designed to sit between your AI assistant and Umbral Market's auction house data. Instead of asking your assistant to download a whole market — tens of thousands of listings and weeks of history — you will ask a normal question in chat, such as what an item costs, whether crafting it is worthwhile, or which market sells it cheapest. The helper will look the answer up for the market you choose and return a small, readable result your assistant can explain, credited to Umbral Market and stamped with when the data was published.

## Before You Start (Planned)

- **Bun** is the planned runtime, matching the sibling servers in this workspace. The exact version requirement will be documented once the package manifest is final.
- **No Umbral Market account or API key is planned.** The helper is designed to read Umbral Market's free public service without signing in.
- **Nothing is planned to be stored on your computer.** Market data is designed to be held in memory only while the helper runs.

## Choosing a Market

Auction prices only make sense for a specific market, so the design asks every question to settle three choices:

- **Region** — Europe or the Americas.
- **Realm type** — the kind of realm, such as PvE, PvP, roleplay, or roleplay-PvP.
- **Faction** — Alliance, Horde, or the neutral Blackwater market.

These choices can be made per question or set once as defaults for a session. The design does not guess: if a choice is missing entirely, the helper is designed to say which choice is missing and ask, rather than silently picking a market for you. The exact setting names and per-question spellings will be documented here once verified.

## What Will Be Here Later

- Verified install and launch steps for your MCP client.
- A first-question walkthrough, from a fresh start to a credited price answer.
- How to change defaults, and how to tell which market an answer describes.

Until then, the [curriculum map](index.md) shows where each piece will live, and [Guides and Workflows](02-guides-and-workflows.md) outlines the kinds of questions the helper aims to answer.

Data by [Umbral Market](https://umbralmarket.com/forever).
