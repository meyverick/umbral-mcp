---
okf_version: "0.2"
type: WikiPage
title: "Getting Started"
tier: beginner
generated: { by: "agent/docs-engineer", at: 2026-12-29T23:23:04Z }
sources: [{ id: manifest, resource: ../package.json }, { id: config, resource: ../src/config.ts }, { id: forever-home, resource: https://umbralmarket.com/forever }, { id: developers, resource: https://umbralmarket.com/forever/developers }]
status: stable
stale_after: 2027-12-29
---

# Getting Started

## The Idea in One Minute

Umbral MCP sits between your AI assistant and Umbral Market's auction house data. Instead of asking your assistant to download a whole market — tens of thousands of listings and weeks of history — you ask a normal question in chat, such as what an item costs, whether crafting it is worthwhile, or which market sells it cheapest. The server looks the answer up for the market you choose and returns a small, readable result your assistant can explain, credited to Umbral Market and stamped with when the data was published.

## Before You Start

- **Bun 1.1.0 or newer** (`>=1.1.0` in the package manifest). The test suite passes on Bun 1.1.0 and on Bun 1.5.0 (Linux).
- **No Umbral Market account or API key.** The server reads Umbral Market's free public service without signing in.
- **Nothing is stored on disk.** Market data is held in memory only while the server runs.

## Run It

From a checkout of this repository, after installing dependencies once:

```sh
bun install
bun src/main.ts
```

Once the package is published to npm — it is not published yet, although its public repository exists — any MCP client can start it directly, with no checkout:

```sh
bunx umbral-mcp
```

`--help` (or `-h`) prints usage and exits 0, and `--version` (or `-v`) prints the package version; neither needs any market configuration.

## Connect an MCP Client

Most MCP clients take a server definition like this one. From a checkout:

```json
{
  "mcpServers": {
    "umbral": {
      "command": "bun",
      "args": ["/path/to/umbral-mcp/src/main.ts"],
      "env": {
        "UMBRAL_REGION": "eu",
        "UMBRAL_REALM": "pve",
        "UMBRAL_FACTION": "horde"
      }
    }
  }
}
```

Pass the entrypoint by absolute path rather than relying on a working-directory field, which many clients ignore. After publishing, the same entry is simply command `bunx` with argument `umbral-mcp` (the `env` block carries over unchanged).

## Choosing a Market

Auction prices only make sense for a specific market, so every question settles three choices: **region** (`eu` or `us`), **realm type** (`normal`, `pve`, `pvp`, `rp`, or `rppvp` — `pve` is the alias for `normal`), and **faction** (`alliance`, `horde`, or `neutral`, the Blackwater house). Values resolve in this order: the tool argument first, then the launch flag, then the environment variable.

| Choice | Argument | Launch flag | Environment variable |
| --- | --- | --- | --- |
| Region | `region` | `--region` | `UMBRAL_REGION` |
| Realm type | `realm` | `--realm` | `UMBRAL_REALM` |
| Faction | `faction` | `--faction` | `UMBRAL_FACTION` |

For example, launch with defaults in the server definition's `env` block (`UMBRAL_REGION=eu`, `UMBRAL_REALM=pve`, `UMBRAL_FACTION=horde`), or on the command line as `bun src/main.ts --region eu --realm pve --faction horde`. A valid argument always overrides the defaults, a blank value counts as absent, and nothing is ever guessed: a missing choice fails with `market_not_set` naming the argument and variable to set, and an invalid configured value fails that tool call with `validation` naming its source. Launching, `--help`, and `--version` need no market configuration at all.

## First Questions to Ask

- "What houses exist in the EU?" — lists every realm type with its Alliance, Horde, and Blackwater house ids.
- "Find items with 'felcloth' in the name." — partial-name search returning ids you can reuse.
- "What does [item] cost on EU PvE Horde, and how has it moved this week?" — current price per house variant, plus hourly or daily history.
- "What does crafting [item] cost, and is it profitable to sell?" — material-by-material cheapest sources, after-cut proceeds, and profit.
- "Make a shopping list for 4× [item A] and 2× [item B]." — combined materials to buy, with intermediate crafts to perform.
- "What are the best deals and strongest trends in this market right now?" — listings far below their usual price, and the biggest risers and fallers.
- "Which items make money bought on EU PvE Horde and sold in Blackwater, or the other way round?" — buy-low/sell-high gains between two houses, in both directions, item by item. (For one named item's price in every house of a region, use the item lookup above — the comparison scans whole houses and takes no single item.)

Item names must be exact (letter case aside) or given by id — see [Guides and Workflows](02-guides-and-workflows.md) for every tool's arguments and how to read its answers.

## Common Errors and Fixes

Every failure is a structured error with a `code`, a plain message, and often a hint. The ones you will meet first:

- **`market_not_set`** — a needed region, realm, or faction is missing everywhere. Pass the argument, or set the matching flag or environment variable above.
- **`validation`** — an argument is bad or out of range, or a configured market value is invalid. The message names the value and the supported choices; fix that one thing and ask again.
- **`ambiguous_item`** — a name matched several different items, or only close partial matches. Use the exact name of one candidate (the error lists them) or search first, then pass the item id.
- **`not_found`** — no such item, house, or recipe. Search by part of a name (`umbral_search`), list the houses (`umbral_houses`), or find recipes (`umbral_recipes`) by product, material, or profession.
- **Stale-looking answers** — check `stale` and `published_at` in the result: data older than 3 hours is flagged stale, and a missing publish time counts as stale. Ask again once Umbral Market republishes; the server refreshes from publish times, not on a timer.
- **`rate_limit`, `upstream`, `timeout`, `network`** — Umbral Market could not be read right now. Wait a moment and retry; the message says which kind of failure it was.
- **`query_rejected`, `query_failed`, `query_timeout`** — a custom question was refused before running, failed while reading, or was stopped at 5 seconds. Ask `umbral_schema` for the tables and columns, simplify the statement, and keep it to one read-only `SELECT`.

Data by [Umbral Market](https://umbralmarket.com/forever).
