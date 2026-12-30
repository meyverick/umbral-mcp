# Changelog

All notable changes to Umbral MCP are recorded here. Versions follow the package manifest.

## 0.1.1 — 2026-12-30

No change in behaviour from 0.1.0. First release published from CI, with a provenance attestation.

## 0.1.0 — 2026-12-30

First release of the Umbral Market MCP server for World of Warcraft: Forever auction houses. Eighteen read-only tools, no account or API key needed, no data stored on disk:

- **Raw market data:** list a region's houses, search items by name or id, look up current prices in every house, hourly/daily price history, in-game item tooltips, filterable and sortable whole-house listings, daily house history, and the full recipe list.
- **Crafting and prices:** craft-cost breakdowns with cheapest-source materials, combined shopping lists for several products, profit rankings (after the auction cut, with thin markets excluded by stated rules), and price checks for item lists. Unknown prices are shown as unknown and make totals incomplete — never quietly zero — and vendor lines show both prorated cost and whole-pack checkout cost.
- **Market signals:** unusually cheap listings versus their usual price, strongest risers and fallers over a configurable window, buy-low/sell-high gains between two houses in both directions, and a one-shot market summary (counts, biggest 24-hour movers, most traded by value).
- **Custom questions:** a read-only SQL tool (`umbral_query`) over guarded, in-memory snapshots with a schema tool (`umbral_schema`) describing every table and column, plus limits on time, memory, concurrency, rows, and result size. Queries run in a killable child process and cannot write files or change data.
- **Honest answers by design:** integer-copper money with readable gold/silver/copper companions, publish-time freshness with a 3-hour stale flag, 60,000-character result cap with paging, structured errors naming the fix, and a visible Data by Umbral Market credit on every result.

Run it with `bunx umbral-mcp` (Bun >= 1.1.0). See the wiki's Getting Started page for setup and the Guides page for every tool and argument.
