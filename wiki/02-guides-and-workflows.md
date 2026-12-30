---
okf_version: "0.2"
type: WikiPage
title: "Guides and Workflows"
tier: practitioner
generated: { by: "agent/docs-engineer", at: 2026-12-29T23:58:57Z }
sources: [{ id: developers, resource: https://umbralmarket.com/forever/developers }, { id: auction-houses, resource: https://umbralmarket.com/forever/auction-houses }, { id: readme, resource: ../README.md }, { id: crafting-tools-test, resource: ../test/crafting-tools.test.ts }, { id: adr-0002, resource: adr/0002-pricing-rules.md }, { id: schema-data, resource: ../src/query/schema-data.ts }, { id: adr-0003, resource: adr/0003-query-isolation.md }]
status: stable
stale_after: 2027-12-29
---

# Guides and Workflows

This page documents the eight raw data tools, the four crafting and price tools, the four market-signal tools, and the two custom-question tools: what each one answers, what you pass to it, and how to read what comes back. Arguments below are listed in full for every tool; the rules that several tools share are collected once, right after this introduction, so they are not repeated tool by tool.

The eight raw tools are `umbral_houses`, `umbral_search`, `umbral_item`, `umbral_item_history`, `umbral_tooltip`, `umbral_house_items`, `umbral_house_history`, and `umbral_recipes`. The four crafting and price tools are `umbral_craft_cost`, `umbral_shopping_list`, `umbral_crafting_profit`, and `umbral_price_check`. The four market tools are `umbral_deals`, `umbral_trends`, `umbral_compare_houses`, and `umbral_market_summary`. The custom-question pair is `umbral_query` and `umbral_schema`.

## Shared Rules

### Choosing a market

Several tools describe one auction house, one region, or the whole game. Market values come from three places, in this order: the tool argument first, then the launch flag, then the environment variable.

| Value | Argument | Launch flag | Environment variable | Allowed values |
| --- | --- | --- | --- | --- |
| Region | `region` | `--region` | `UMBRAL_REGION` | `eu`, `us` |
| Realm type | `realm` | `--realm` | `UMBRAL_REALM` | `normal`, `pve`, `pvp`, `rp`, `rppvp` |
| Faction house | `faction` | `--faction` | `UMBRAL_FACTION` | `alliance`, `horde`, `neutral` |

- `pve` is an alias for `normal`: results always report the canonical `normal` slug.
- `neutral` is the Blackwater house.
- A missing value is never guessed. If a needed value is absent everywhere, the call fails with `market_not_set`, naming the missing value and where to set it. An invalid value fails with `validation`, naming the source.
- Tools that need only a region (`umbral_houses`, `umbral_item`) never ask for realm or faction. Tools that need one house need all three values — that includes the crafting, price, market, and `umbral_query` tools below. `umbral_search`, `umbral_recipes`, and `umbral_schema` are global and need no market at all; their results say `market: "global"` instead of a market summary.

### Naming an item

Where a tool takes an item, pass either its item id or its exact name:

- An id may be a number or a numeric string, and must be a positive integer. Ids need no lookup.
- A name must match one listed item's name exactly, ignoring letter case. Variants of an item share its id and name.
- If several different items share the exact name, or only close partial matches exist, the call fails with `ambiguous_item` and lists candidates (item id and name) instead of picking one.
- If nothing matches, the call fails with `not_found` and suggests `umbral_search`.
- The `umbral_search` `query` must be at least 2 characters after trimming, and so must a name (rather than an id) passed as `umbral_item`'s `item` or as `umbral_recipes`' `product` or `reagent` when that name is looked up through search. A shorter query or name fails with `validation` before any request is sent; an id passed to `umbral_item` or `umbral_recipes` needs no lookup and is unaffected.

Results carry a `url` for each item, pointing to its page at `https://umbralmarket.com/forever/item/<id>`.

### Paging through long lists

Most list tools page the same way:

- `limit` is an integer from 1 to 200, default 20, unless a tool states a lower maximum.
- `offset` is a non-negative integer, default 0.
- Every page carries `page` with `limit`, `offset`, `total` (matching rows overall), `returned`, `has_more`, `next_offset`, and `truncated`. Pass `next_offset` as the next call's `offset` to keep walking; it is `null` when nothing remains.
- A whole result is capped at 60,000 characters. If a page would exceed the cap, fewer rows come back with `truncated: true` and `next_offset` pointing at the first omitted row — ask again from there. If even the first row cannot fit, the call fails with `validation` and tells you to narrow the filters.

`umbral_search` is the exception: upstream caps ranked matches at 50 with no server-side offset or total, so the tool fetches that capped set once per call and pages it locally. Its `limit` maximum is 50, and `page.total` is the size of that capped set, not a grand total.

`umbral_trends`, `umbral_market_summary`, and `umbral_shopping_list` also page a little differently: they return several sections at once, and all sections share one page size and the same `next_offset` — `limit` is the maximum rows per section, the same `offset` is applied to each section, and each section reports its own page object (`risers_page`, `fallers_page`, `most_traded_page`; for the shopping list, `products_page`, `intermediate_crafts_page`, and `materials_page`) with its own `total`, `returned`, and `truncated`, while `next_offset` is identical across sections (also reported once at the top level) and is `null` only when no section has more rows. Paging with that shared offset returns each row once and never repeats one. When the 60,000-character cap binds, the shared page size shrinks so every section fits together, and a section that returns fewer rows than its full slice reports `truncated: true`.

### Money

Prices are integer copper, with a readable companion: `min_price` beside `min_price_text`, and likewise for `market_value` and `median`. For example, 123456 copper appears as `123456` and `"12g 34s 56c"`. An unknown price is `null` in both fields — never zero. Averaged values (such as market and median estimates) are rounded to the nearest copper, keeping the number and its text in agreement; results affected by such rounding carry a `notes` entry saying so.

### Freshness

Results that describe a market carry the data's publish time, which is when Umbral Market published it — not when you asked: `published_at` (ISO time), `published_at_unix` (unix seconds), `age_seconds`, and `stale`, which is `true` once the data is more than 3 hours old. A missing publish time is reported as `null`s and counts as stale. Some rows also carry their own `published_at` and `stale`, so one old house in a list is visible even when the rest are fresh.

`umbral_search`, `umbral_recipes`, and `umbral_schema` are global lookups with no market publish time, so freshness and `stale` do not apply to them. Tools that mix listings with history (`umbral_deals`, `umbral_trends`, `umbral_crafting_profit`, `umbral_query`, and `umbral_market_summary`) report the oldest publish time across the snapshots they used — listings and history alike — and compute `stale` from that oldest time, never from the fresher one alone.

### Credit and errors

Every successful result includes an `attribution` block crediting Data by Umbral Market, with its text, its URL `https://umbralmarket.com/forever`, and that link as HTML. Market results also name the market they describe.

Every failure is a structured error: an MCP error result whose text is JSON shaped as `{ "error": { "code": ..., "message": ..., "status": ..., "hint": ... } }`, where `status` and `hint` appear only when relevant. Codes you may meet from these tools: `validation` (a bad argument), `market_not_set` (a missing market value), `not_found` (no such item or house), `ambiguous_item` (a name matched more than one item), `rate_limit`, `upstream`, `timeout`, and `network` (the data service could not be read), plus the custom-question codes `query_rejected` (the statement is refused before it runs), `query_failed` (the read itself failed), and `query_timeout` (the query was stopped at its time limit). Messages say what was wrong and what to pass instead; nothing is silently guessed or defaulted. Unknown arguments are rejected with `validation` naming the accepted arguments — including unknown keys inside `items[]` and `price_overrides[]` entries, which name the entry and field at fault.

## The Eight Raw Data Tools

### `umbral_houses` — which houses exist in a region

Lists every realm type of a region with its Alliance, Horde and Blackwater house ids, auction and item counts, and publish times, so you can see which realm types exist and which are empty before choosing a market. Empty realm types are marked rather than hidden.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `region` | string: `eu` \| `us` | No | From `--region` / `UMBRAL_REGION` when omitted; never guessed if unset everywhere |

Nothing is paged. The result names the `region` and its `default_set`, and lists `sets`, one per realm type: `set`, `label`, the canonical `realm` slug (`null` for the reserved set), `empty`, per-set `published_at` / `published_at_unix`, and `houses` with one entry per faction (`alliance`, `horde`, `neutral`), each holding `house_id`, `listings`, and `n_items` — the counts are `null` when the service did not report them.

### `umbral_search` — find items by name or id

Finds listed items whose name contains your text, or the item with your id, across all houses. Use it to discover an exact name or id before asking for prices.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `query` | string | Yes | At least 2 characters after trimming, at most 80 characters; name text or an item id |
| `limit` | integer | No | Default 20; minimum 1, maximum 50 |
| `offset` | integer | No | Default 0; minimum 0; within the capped ranked set of at most 50 |

Results say `market: "global"` and echo the `query`. Each item has `id`, `name`, `quality`, and `url`. Because upstream caps matches at 50, `source_may_have_more` is `true` when a full 50 came back and more matches may exist beyond the cap; `page.total` counts only the capped set you received. A query shorter than 2 characters after trimming fails with `validation` and no request is sent.

### `umbral_item` — one item's price in every house of a region

Gives one item's current price in every house of a region — one row per variant (each variant has its own `bkey` and `sfx`), in the order the service returns them — plus its sales figures when available.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `item` | integer id or string | Yes | Id (number or numeric string), or the exact item name; see naming an item above |
| `region` | string: `eu` \| `us` | No | From `--region` / `UMBRAL_REGION` when omitted; never guessed if unset everywhere |
| `limit` | integer | No | Price rows per page; default 20, maximum 200 |
| `offset` | integer | No | Default 0; minimum 0 |

The result describes the `item` (`id`, `name`, `quality`, `url`, `item_level`, `required_level`, `item_class`, `item_subclass`, and `inventory` and `icon`, which are `null` when unknown) and pages through `prices`. Each price row names its `house_id`, `set`, `label`, and `faction`, its variant keys `bkey` and `sfx`, the money pairs `min_price`, `market_value`, and `median`, `quantity`, `auctions`, its own `published_at` / `published_at_unix` and `stale`, and `scanned_at` (`null` when unreported). The `tsm` sales block (`sales_scope` — `"region-wide estimates"`, so these figures describe the whole region, not the one house — plus `sold_per_day`, `sale_rate`, and the money pairs `avg_sale`, `market`, and `historical`, plus `published_at`) is `null` when the service has no sales figures for the item. The top-level freshness reflects the oldest price row's publish time.

### `umbral_item_history` — one item's price history in one house

Shows how one item's prices in one house have moved over time: hourly points for the shorter periods, daily points for the longer ones. The result states which resolution you got.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `item` | integer id or string | Yes | Id, or the exact name as listed in the chosen house |
| `region` | string: `eu` \| `us` | No | Market selection as above; no value is guessed |
| `realm` | string: `normal` \| `pve` \| `pvp` \| `rp` \| `rppvp` | No | Market selection as above; `pve` = `normal` |
| `faction` | string: `alliance` \| `horde` \| `neutral` | No | Market selection as above; `neutral` = Blackwater |
| `period` | string: `24h` \| `7d` \| `30d` \| `all` | No | Default `7d` |
| `bkey` | string | No | Omitted or an empty string selects the plain item; a variant's key (from `umbral_item` or `umbral_house_items`) selects that variant only — there is no all-variants history |
| `limit` | integer | No | Points per page; default 20, maximum 200 |
| `offset` | integer | No | Default 0; minimum 0 |

`24h` and `7d` return hourly points; `30d` and `all` return daily points. Points always come back newest first, whatever order the service returned them in, and the result says so with `order: "newest_first"`; paging with `offset` therefore walks from newest to oldest. The result echoes the `period`, the `resolution` (`"hourly"` or `"daily"`) with `resolution_unit` (`"1h"` or `"1d"`), the `house_id`, and — only when you supplied one — the `bkey`. Each row in `rows` has `ts` and `time`, the money pairs `min_price`, `market_value`, and `median`, and `quantity`; money values are `null` when no price was recorded at that point.

### `umbral_tooltip` — an item's in-game description, with its house price

Returns an item's in-game tooltip lines exactly as the game shows them, together with the chosen house's current lowest and market price.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `item` | integer id or string | Yes | Id, or the exact name as listed in the chosen house |
| `region` | string: `eu` \| `us` | No | Market selection as above; no value is guessed |
| `realm` | string: `normal` \| `pve` \| `pvp` \| `rp` \| `rppvp` | No | Market selection as above; `pve` = `normal` |
| `faction` | string: `alliance` \| `horde` \| `neutral` | No | Market selection as above; `neutral` = Blackwater |

Nothing is paged. The result identifies the `item` (`id`, `name`, `quality`, `url`, `icon`), then `lines`: one entry per tooltip line with its `color`, `right_text`, and `kind` (`null` when absent), its `text` (`null` on separator lines that carry none, such as the `kind: "hr"` line), and the money pair `amount` / `amount_text` on money lines (integer copper with its readable companion; both `null` on every other line). Upstream `notes` follow as plain strings. The `price` block carries `house_id`, the money pairs `min_price` and `market_value`, `quantity`, and its own `published_at`, `published_at_unix`, and `stale`; it is `null` when the house has no current price for the item.

### `umbral_house_items` — browse one house's listings, filtered and sorted

Lists one house's current listings, filtered and sorted for you and returned a page at a time. Filters combine: a row must pass every filter you set.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `region` | string: `eu` \| `us` | No | Market selection as above; no value is guessed |
| `realm` | string: `normal` \| `pve` \| `pvp` \| `rp` \| `rppvp` | No | Market selection as above; `pve` = `normal` |
| `faction` | string: `alliance` \| `horde` \| `neutral` | No | Market selection as above; `neutral` = Blackwater |
| `query` | string | No | Case-insensitive substring of the item name (the English name too, when a localized answer carries one) |
| `quality` | integer | No | Minimum 0, maximum 7; exact match |
| `item_class` | integer | No | Minimum 0; exact match |
| `min_item_level` | integer | No | Minimum 0; must not exceed `max_item_level` |
| `max_item_level` | integer | No | Minimum 0 |
| `min_price` | integer | No | Minimum 0, in copper, on the lowest buyout; rows with no price are excluded when set |
| `max_price` | integer | No | Minimum 0, in copper, on the lowest buyout; must not be below `min_price` |
| `min_quantity` | integer | No | Minimum 0 |
| `sort` | string | No | Default `id`; one of `id`, `name`, `quality`, `item_level`, `min_price`, `market_value`, `median`, `quantity`, `auctions`; prefix `-` for descending |
| `limit` | integer | No | Default 20, maximum 200 |
| `offset` | integer | No | Default 0; minimum 0 |

Rows are ordered by the requested sort key, with rows missing a price always last; ties break by item id, then variant keys, so walking pages with `next_offset` covers every matching row exactly once. Each row in `rows` carries `id`, `name`, `url`, `quality`, variant keys `bkey` and `sfx`, `item_class`, `item_subclass`, `item_level`, `required_level`, `icon`, the money pairs `min_price`, `market_value`, and `median`, `quantity`, `auctions`, and `change_24_percent` (`null` when unreported).

### `umbral_house_history` — one house's daily values for many items

Browses one house's daily price values per item, paged by item id. A day with no listings for an item comes back as `null`, so gaps stay visible instead of looking like zero prices.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `region` | string: `eu` \| `us` | No | Market selection as above; no value is guessed |
| `realm` | string: `normal` \| `pve` \| `pvp` \| `rp` \| `rppvp` | No | Market selection as above; `pve` = `normal` |
| `faction` | string: `alliance` \| `horde` \| `neutral` | No | Market selection as above; `neutral` = Blackwater |
| `item_ids` | array of integer ids or numeric strings | No | Only these items; each id must be a positive integer |
| `from` | string | No | First day, `YYYY-MM-DD` (a real calendar date), UTC, inclusive |
| `to` | string | No | Last day, `YYYY-MM-DD`, UTC, inclusive; must not be before `from` |
| `limit` | integer | No | Items per page; default 20, maximum 200 |
| `offset` | integer | No | Default 0; minimum 0 |

The result lists the selected `days` (each with `date` as `YYYY-MM-DD` and `ts`, the unix seconds of that day's start) and one row per item in `rows`, ordered by item id. Each row has `id`, `url`, and `values` aligned with `days`: each entry is either `null` (no listings that day) or a day object with `date`, the money pairs `min_price`, `market_value`, and `median`, and `quantity`. Daily market and median values are averaged prices, rounded to the nearest copper.

### `umbral_recipes` — which recipes make an item, and what they need

Lists profession recipes for the whole game — product, yield, materials, skill levels, and the items that teach them. No market is needed; results say `market: "global"`.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `profession` | string | No | One of `alchemy`, `blacksmithing`, `cooking`, `enchanting`, `engineering`, `first-aid`, `fishing`, `herbalism`, `leatherworking`, `mining`, `skinning`, `tailoring` |
| `product` | integer id or string | No | The item the recipe makes, by id or exact name; the resolved id is reported back as `product_id` |
| `reagent` | integer id or string | No | A material item, by id or exact name; the resolved id is reported back as `reagent_id` |
| `limit` | integer | No | Default 20, maximum 200 |
| `offset` | integer | No | Default 0; minimum 0 |

Every argument is optional: with no filters you get the first page of all recipes, in a fixed order — profession, then name, then recipe id (recipes without one last), then spell. Each row in `rows` has `recipe_id` (`null` when the service reports none), `spell`, `name`, `profession`, `product` (`{id, url, name}`, or `null` for recipes that make no item, such as enchants), `product_quantity` (how many per craft; `null` for recipes that make no item), `materials` (each `{id, url, name, quantity}`), `taught_by` (each `{id, url, name}`; an empty list means the recipe is learned from a trainer), and `skill`, `yellow`, `grey` (`null` when unreported). Rows for recipes that have a cooldown also carry `cooldown_minutes`, `cooldown_hours`, and `cooldown_group`. Item `name`s are filled in from the configured market's listings when one is configured and readable (vendor-known items included); otherwise — no market configured, or the listings cannot be read — every `name` is `null`. No market is ever required for this tool.

## The Four Crafting and Price Tools

These tools answer buying and selling questions for one house: what crafting something costs, what to buy for several products, which recipes are profitable, and what a list of items costs. The full rules, with caveats, are in the [pricing decision record](adr/0002-pricing-rules.md) and the [architecture page](03-architecture-and-internals.md); the short version follows, because it changes how every number below should be read.

### How their numbers work

- **Price basis and the plain row.** House prices come from the item's plain (un-suffixed) listing row. `price_basis` chooses which price on that row: `market` (market value, the default), `lowest` (lowest buyout), or `median`. An item listed only with suffixes has no single house price, so it is priced only by a caller override or a vendor entry — otherwise it is unknown. Item names in these tools resolve exactly (case-insensitive) against the chosen house's listings, as above.
- **An override wins outright; otherwise the cheapest complete source wins.** An override price, if given for an item, is used as is — it is not compared by price, even when another source would be cheaper. Otherwise, for each material the tools compare the vendor cost, buying at the basis price, and crafting the item, and take the cheapest complete option. `umbral_price_check` does the same: an override as is, otherwise vendor against house price.
- **Unknown is never zero.** A material with no determinable price is `unknown` with a null cost. Crafting totals containing one are `null` with `complete: false`; `umbral_price_check` sums only what it knows and lists the rest as `unpriced`; `umbral_crafting_profit` excludes such recipes and counts them. Nothing unknown is quietly counted as free.
- **Auction cut.** Selling is charged the selling house's cut: 5% in Alliance and Horde houses, 15% in the neutral Blackwater house, rounded down to whole copper. That rounding follows Umbral's stated rule and has not been confirmed with an odd-price sale in game. The refundable deposit is never subtracted. Results report the `auction_cut_percent` in effect.
- **Vendor prices are base prices, sold in whole packs.** Vendor entries are a curated list, priced at base vendor prices. The user checked six in game on 2026-12-29: at Honored standing they pay 10% less. The server does not apply that discount, and results with vendor lines say so. Vendors sell whole packs (`bundle_size` units at the bundle price), so line `cost` is prorated per unit (rounded to the nearest copper, flagged `estimated_prorated` when prorating was needed), while `buy_quantity` rounds up to whole packs and `checkout_cost` is what those packs cost. `total_cost` uses the prorated figures; `total_checkout_cost` replaces vendor lines with their checkout costs — that second total is what you would actually pay at the vendor.
- **Combined demand and leftovers.** Demand for the same item merges before it is decided: shared materials are summed and bought once, and crafts round up to whole yields once on the combined amount. Surplus from rounding up is the `leftover_quantity`, and leftovers cover later demand for the same item before more is bought or crafted.
- **Intermediates and cooldowns.** By default (`intermediates: "same"`) an intermediate is crafted only by a recipe from the same profession as the recipe consuming it; `"none"` buys intermediates instead, `"any"` allows any profession. The product you asked for is always crafted as the top recipe. Cooldown products are bought, never crafted as intermediates, and cooldown recipes are not used for intermediates either; a cooldown product asked for directly can still be the top craft. Cooldown marks follow the recipe: a craft line or recipe row is marked only if that recipe itself has a cooldown, and a bought item is marked only when every recipe that makes it has one. Marked results carry `cooldown_minutes`, the accompanying `cooldown_hours`, and `cooldown_group`.
- **Loops.** Recipes that need each other in a circle do not loop forever: an item already being made further up the same chain is bought directly where a price exists, or reported `unknown` with reason `loop`, leaving the total incomplete.
- **Listings are offers, not sales.** House prices and `listed_quantity` are current listings. Asking for more units than are listed still prices every wanted unit at the basis price and adds a `quantity_exceeds_listed` warning — compared on the item's total bought quantity across the whole cost tree or list, so two branches buying 6 each both warn when only 10 are listed. Sales-per-day figures are region-wide estimates, and selling proceeds assume the whole yield sells at the basis price.

### Worked example

From the test "breaks down cheapest sources: buy, vendor prorated, and a same-profession craft" (`umbral_craft_cost` in `../test/crafting-tools.test.ts`, named in this page's sources): crafting 1 Profit Potion at the default `market` basis in a faction house (5% cut reported) needs 2 Material A bought at market value 1000 copper each — cost 2000; 3 Empty Vials from a vendor whose base price is 20 copper for a pack of 5 — prorated cost 12, but bought as one pack for a checkout cost of 20; and 1 Intermediate crafted in the same profession from 4 Raw Stuff bought at 100 each — cost 400. The result is one craft, `total_cost` 2412 (`"24s 12c"`), and `total_checkout_cost` 2420 (`"24s 20c"`), because the vials are prorated in the first total and paid for as a whole pack in the second.

### Arguments the crafting tools share

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `region` | string: `eu` \| `us` | No | Market selection as above; no value is guessed |
| `realm` | string: `normal` \| `pve` \| `pvp` \| `rp` \| `rppvp` | No | Market selection as above; `pve` = `normal` |
| `faction` | string: `alliance` \| `horde` \| `neutral` | No | Market selection as above; `neutral` = Blackwater (15% auction cut; faction houses 5%) |
| `price_basis` | string: `market` \| `lowest` \| `median` | No | Default `market`; the house price used for buying (and, in `umbral_crafting_profit`, selling) |
| `intermediates` | string: `same` \| `none` \| `any` | No | Default `same`; all crafting tools except `umbral_price_check`, which never crafts |
| `price_overrides` | array of `{item, price}` | No | Caller-supplied unit prices in copper; `item` is an id or exact house-listed name, `price` a non-negative integer; each item at most once; an override wins for that item (source `override`) |

Every result also reports the `price_basis` and `auction_cut_percent` in effect, names the market, and follows the shared money, freshness, credit, and error rules above. Material lines come in four source flavours: `override`, `vendor`, and `buy` lines carry `unit_price` and `cost` money pairs (buy lines also `listed_quantity`, and a `quantity_exceeds_listed` warning when the item's total bought quantity across the whole result exceeds what is listed; vendor lines also the bundle and checkout fields above; `unit_price` may be fractional for a vendor bundle and is shown rounded to whole copper through the money pair); `craft` lines carry their own `crafts`, `produced_quantity`, `leftover_quantity`, `recipe`, and `cost`; `unknown` lines carry a null `cost` and a `reason` such as `no_price`, `cooldown_must_be_bought`, `suffix_only_no_plain_row`, or `loop`.

### `umbral_craft_cost` — what crafting one product costs, material by material

Breaks down crafting a product: the whole crafts needed, each material's cheapest source, and the total.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `item` | integer id or string | Yes | Product item id, or its exact name in the chosen house |
| `quantity` | integer | No | Units to craft; default 1, minimum 1; crafts round up to whole yields |
| `region` / `realm` / `faction` / `price_basis` / `intermediates` / `price_overrides` | — | No | Shared crafting arguments, as above |

The result identifies the `item` (`id`, `name`, `url`, plus cooldown fields when the product is a cooldown product), echoes `quantity`, and reports `crafts`, `produced_quantity`, and `leftover_quantity` for the top recipe in `recipe` (`recipe_id`, `spell`, `name`, `profession`, `quantity` — the yield per craft), with its cooldown fields when the recipe itself has a cooldown. `materials` holds one line per material the crafts need, in the shared line shapes above. `complete` says whether everything was priced; `total_cost` is null when it was not, and `total_checkout_cost` gives the whole-pack vendor total. An item no recipe makes fails `not_found`, suggesting `umbral_recipes`. Nothing is paged.

### `umbral_shopping_list` — the combined materials to obtain for several products

Expands one or more products into the combined materials to get, with the intermediate crafts to perform along the way.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `items` | array of `{item, quantity}` | Yes | 1 to 200 entries; `item` is an id or exact house-listed name, `quantity` an integer, minimum 1, default 1; duplicate items combine their quantities |
| `region` / `realm` / `faction` / `price_basis` / `intermediates` / `price_overrides` | — | No | Shared crafting arguments, as above |
| `limit` / `offset` | integer | No | Rows per section per page; default 20, maximum 200 / offset default 0, shared by all three sections |

`products` lists each requested product (quantities combined) with its `crafts`, `produced_quantity`, `leftover_quantity`, top `recipe`, and cooldown fields. `intermediate_crafts` lists each intermediate crafted for them, with the same craft fields. `materials` is the combined list of what to obtain — each shared material summed once, in the shared line shapes. All three sections page together with one shared page size, one `offset`, and one identical `next_offset` (with `products_page`, `intermediate_crafts_page`, and `materials_page` page objects; `page` mirrors the materials page), so paging returns each row once. `complete`, `total_cost`, and `total_checkout_cost` always cover the whole list, not just the page. A requested item no recipe makes fails `not_found`.

### `umbral_crafting_profit` — which recipes are worth crafting in one house

Ranks recipes by profit after the auction cut. All money figures are per craft (one craft yields `product_quantity` units and the proceeds cover the whole yield), except `product_price`, which is the unit price.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `profession` | string | No | One of the twelve professions (see `umbral_recipes`); omitted ranks every profession |
| `min_profit` | integer | No | Only recipes with at least this profit per craft, in copper; may be negative |
| `max_material_cost` | integer | No | Only recipes whose per-craft material cost is at most this many copper; minimum 0 |
| `cooldown` | string: `any` \| `only` \| `none` | No | Default `any`; `only` ranks cooldown recipes, `none` excludes them |
| `rank_by` | string: `profit` \| `margin` \| `daily_potential` | No | Default `profit` |
| `min_sold_per_day` | number | No | Default 1; minimum 0; thin-market rule, see below |
| `min_listed_days` | integer | No | Default 7; minimum 0, maximum 14; thin-market rule, see below |
| `region` / `realm` / `faction` / `price_basis` / `intermediates` / `price_overrides` | — | No | Shared crafting arguments, as above; `price_basis` prices buying and selling |
| `limit` / `offset` | integer | No | Ranked rows per page; default 20, maximum 200 / offset default 0 |

Each row reports the recipe (`recipe_id`, `spell`, `name`, `profession`), its `product` (`id`, `url`, `name`) and `product_quantity`, the money pairs `product_price` (unit), `proceeds` (whole yield after the cut), `material_cost`, and `profit` (proceeds minus material cost; money pairs here can be negative, shown with a minus in the text), `margin_percent` (profit divided by after-cut proceeds, `null` when proceeds are zero), and `daily_potential` (per-unit profit × sales per day — per-craft profit × sales per day ÷ yield — `null` when sales are unknown). Rows also show `sales_per_day`, `listed_days_last_14`, and cooldown fields. Only recipes with a product price and every material priced are ranked, best first (ties then break by profit, product id, profession, and spell).

Thin markets are skipped by default and counted, never silently dropped: a product selling less than `min_sold_per_day` (default 1) per day, a product whose sales figure is unknown (while that threshold is above zero; setting it to 0 admits unknown sales, shown as `null`), or a product listed on fewer than `min_listed_days` (default 7) of the last 14 days. The result's `excluded` counts state every reason separately: `no_item_product` (recipes that make no item, such as enchants — counted here rather than as missing prices), `missing_product_price`, `missing_material_price`, `filtered_out` (recipes removed by `min_profit` or `max_material_cost`), `thin_sold_per_day`, `thin_unknown_sales`, and `thin_listed_days`. The result echoes `profession` (`null` when omitted), `rank_by`, `min_sold_per_day`, and `min_listed_days`, and its notes repeat that sales figures are region-wide estimates and that daily potential ignores cooldowns.

### `umbral_price_check` — what a list of items costs in one house

Prices each requested item at the cheaper of its vendor and house price — or its override — with no crafting involved.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `items` | array of `{item, quantity}` | Yes | 1 to 200 entries; `item` is an id or exact house-listed name, `quantity` an integer, minimum 1, default 1; duplicate items combine their quantities |
| `region` / `realm` / `faction` / `price_basis` / `price_overrides` | — | No | Shared crafting arguments, as above (no `intermediates`: nothing is crafted) |
| `limit` / `offset` | integer | No | Priced rows per page; default 20, maximum 200 / offset default 0 |

Priced items appear in `rows` with `id`, `url`, `name`, `quantity`, `source` (`override`, `vendor`, or `buy`), and `unit_price` / `total` money pairs. Vendor rows also carry `bundle_price`, `bundle_size`, `buy_quantity`, `checkout_cost`, and `estimated_prorated`, plus the house `unit_price` as `house_unit_price` and `listed_quantity` when a house price exists (a vendor item with no listing is still priced); buy rows carry `listed_quantity` and a `quantity_exceeds_listed` warning when wanted units exceed the listed count. Items with no override, vendor, or plain-row house price appear separately in `unpriced` (`id`, `url`, `name`, `quantity`). `known_total` sums the priced rows only — unpriced items contribute nothing, and `known_count` / `unpriced_count` say how many fell on each side. Only the plain row prices an item here, so a suffix-only item is unpriced unless an override or vendor entry covers it.

## The Four Market Tools

These tools scan a whole house for patterns — unusually cheap listings, strongest price moves, cross-house gains, and a one-shot overview. Two shared rules first:

- **Thin markets are skipped by default, with per-rule counts.** `min_sold_per_day` (number, minimum 0, default 1) skips items selling less than that per day; while it is above zero, items whose sales figure is unknown are also skipped. Setting it to 0 admits both rare sellers and unknown sales figures (shown as `null`). `min_listed_days` (integer, 0 to 14, default 7) skips items listed on fewer than that many of the last 14 days (a day counts when the house history shows a quantity above zero). Each tool reports its own skip counts (`skipped` for deals, trends, compare, and summary; `excluded` on `umbral_crafting_profit`), separately per rule, so a short answer explains its own gaps. Sales-per-day figures are region-wide estimates, and every one of these results says so in its notes.
- **Only the plain row speaks for an item.** Deals, trends, compare, and summary all read the plain (un-suffixed) listing row; suffix-only items have no single price there and are skipped (the summary counts them as `no_plain_row`). None of the four takes `price_basis` or `price_overrides`, except compare houses, whose `price_basis` prices the sell side only (below).

### `umbral_deals` — listings priced well below their usual price

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `region` / `realm` / `faction` | string | No | Market selection as above; no value is guessed |
| `min_discount` | number | No | Minimum percent below the usual price; default 30, minimum 0, maximum 100 |
| `min_sold_per_day` / `min_listed_days` | number / integer | No | Thin-market rules above; defaults 1 and 7 |
| `limit` / `offset` | integer | No | Deal rows per page; default 20, maximum 200 / offset default 0 |

An item qualifies when its lowest buyout (`min_price_copper` on the plain row) is at least `min_discount` percent below its usual price: the median daily market value of the 14 days before the current (latest snapshot) day, over listed days only, rounded to the nearest copper. Each row reports `id`, `url`, `name`, the money pairs `lowest_price`, `usual_price`, and `market_value` (what the item goes for now, beside the two prices the discount is worked from; `null` when unreported), `discount_percent` (two decimals), `profit` — the resale gain at the usual price after this house's auction cut (5%, or 15% in Blackwater), as a signed money pair covering one unit — `listed_quantity`, `sales_per_day`, and `listed_days_last_14`. `profit` assumes the price returns to `usual_price`; compare it with the current `market_value` before buying. The price bases are stated, not implied: `buy_price_basis` is `"lowest_buyout"` and `usual_price_basis` is `"median_daily_market_value_previous_14_days"`, on every row and at the top level. Rows are ordered by discount descending, then profit descending, then item id. The result echoes `auction_cut_percent`, `min_discount`, and both thin thresholds, and counts skips separately as `no_lowest_price` (no plain row or no lowest price), `no_usual_price` (no usable 14-day median), `below_min_discount`, and the three thin rules.

### `umbral_trends` — the strongest risers and fallers over a window

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `region` / `realm` / `faction` | string | No | Market selection as above; no value is guessed |
| `window` | integer | No | Window in days; default 7, minimum 6, maximum 45 |
| `min_sold_per_day` / `min_listed_days` | number / integer | No | Thin-market rules above; defaults 1 and 7 |
| `limit` / `offset` | integer | No | Rows per section per page; default 20, maximum 200 / same offset applied to both sections, default 0 |

For each item with a plain row, the tool compares the median listed market value of the last 3 days of the window with that of its first 3 days (the window ends at the latest snapshot day): `change_percent` is last median versus first median, shown to two decimals. Items with no listed values at either end (or a first median of zero) are counted as `missing_end`; items with no change are left out entirely. Risers and fallers are separate sections, strongest first — risers by percentage change descending, fallers by percentage change ascending (most negative first), each then by the absolute copper move, then item id — so fallers are not buried behind risers. Each row reports `id`, `url`, `name`, `direction` (`rising` or `falling`), `first_median` and `last_median` money pairs (rounded to the nearest copper), `change_percent`, `sales_per_day`, and `listed_days_last_14`, under `risers` and `fallers` with a `risers_page` and `fallers_page` page object each. The result echoes `window_days` and both thin thresholds, and counts `missing_end` plus the three thin rules under `skipped`.

### `umbral_compare_houses` — gains from buying in one house and selling in another

Compares the chosen house with another house of the same region and realm type, in both directions: buy at the lowest buyout in one house, sell at the sell-side value in the other. Gain per unit is the after-cut proceeds in the selling house minus the lowest buyout in the buying house, and only positive gains are listed.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `region` / `realm` / `faction` | string | No | The chosen house, by market selection as above |
| `compare_with` | string: `alliance` \| `horde` \| `neutral` | No | The other faction; default `neutral` (Blackwater). Required when the chosen faction is `neutral`, and must differ from the chosen faction |
| `price_basis` | string: `market` \| `lowest` \| `median` | No | Sell-side price basis; default `market`. Buys are always at the lowest buyout |
| `min_sold_per_day` / `min_listed_days` | number / integer | No | Thin-market rules above; defaults 1 and 7; listed-days are judged on the selling house |
| `limit` / `offset` | integer | No | Rows per page; default 20, maximum 200 / offset default 0 |

Each row names the direction and the arithmetic: `buy_house_id` / `buy_faction`, `sell_house_id` / `sell_faction`, `lowest_price` (the buyout paid), `sell_price` (the sell-side basis value), `proceeds` (sell price after the selling house's cut), `gain` (proceeds minus lowest price, per unit), and the selling house's `auction_cut_percent` for that row, all as money pairs beside `id`, `url`, and `name`. Two fields help you spot a single absurd listing before trusting a gain: `sell_usual_price`, the selling house's usual price (median daily market value of the 14 days before its latest day, `null` when there is none) — a `sell_price` far above it is probably one stray listing, not a market — and `sell_listed_quantity` with `sell_auctions`, how much is actually listed on the sell side. Rows also show the selling house's `sales_per_day` and `listed_days_last_14`. Rows are ordered by gain descending, then item id, then buy house id. The result names both houses (`houses.chosen`, `houses.compare`), each with its own `auction_cut_percent` and its own `published_at` / `published_at_unix` / `stale` (that house's oldest of its listings and history publish times), while the top-level publish time is the oldest across both houses. It echoes `compare_with`, `price_basis`, and both thin thresholds, notes that sales figures are region-wide estimates, and — when the pair is Alliance and Horde — notes that a character of each faction is needed to buy and sell across those houses. Thin skips are counted per rule under `skipped`, once per direction that failed them.

### `umbral_market_summary` — one house at a glance

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `region` / `realm` / `faction` | string | No | Market selection as above; no value is guessed |
| `limit` | integer | No | Rows per section; default 20, maximum 200 |
| `offset` | integer | No | Default 0; applied to every section |
| `min_sold_per_day` / `min_listed_days` | number / integer | No | Thin-market rules above; defaults 1 and 7 |

The header counts describe the whole house snapshot: `item_count` distinct item ids, `listing_count` total auctions across all rows, and `listed_units` total listed quantity across all rows (variants included). Three sections follow, each capped by `limit` at the shared `offset`, each with its own page object (`risers_page`, `fallers_page`, `most_traded_page`):

- `risers` and `fallers` — the biggest 24-hour movers by the upstream `change_24_percent`, strongest first (risers descending, fallers ascending). Each row reports `id`, `url`, `name`, `change_24_percent`, `sales_per_day`, and the `market_value` and `min_price` money pairs. Items with no reported 24-hour change appear in neither section.
- `most_traded` — the most traded items by value, `sales_per_day` × market value (shown rounded, as the `traded_value` money pair), descending. Each row reports `id`, `url`, `name`, `sales_per_day`, `market_value`, and `traded_value`.

Items without a plain row are counted as `no_plain_row`, and the three thin rules are counted per rule, all under `skipped`; ineligible items appear in no section. All three sections share one page size and one identical `next_offset` (also reported at the top level), so walking pages with that offset returns each row once; when the character cap binds, the shared page size shrinks and the result reports `truncated: true` at the top level and in any section cut short.

## Custom Questions: `umbral_query` and `umbral_schema`

For anything the ready-made answers miss, `umbral_schema` describes the tables `umbral_query` can read, and `umbral_query` runs one careful read-only question against one house's data. The isolation design — statement guard, read-only in-memory image, killable child process with a watchdog — is recorded in the [query isolation decision record](adr/0003-query-isolation.md).

### `umbral_schema` — the tables and columns available to custom questions

Takes no arguments. The result says `market: "global"`, lists every table with its columns, types, units, and descriptions exactly as built, and reports the query limits, the money unit (`copper (integer copper in *_copper columns)`), and example queries that can be run verbatim. The tables are:

- `listings` — Current listings for the chosen house, one row per variant (plain item has bkey ''). Columns: `id` (INTEGER, item id), `bkey` (TEXT, variant key; empty string is the plain item), `sfx` (TEXT, variant suffix text), `name` (TEXT, item name), `quality` (INTEGER, quality 0-7), `item_class` (INTEGER, item class id), `item_subclass` (INTEGER, item subclass id), `item_level` (INTEGER, item level), `required_level` (INTEGER, required level), `min_price_copper` (INTEGER, copper; lowest buyout per unit, or null when unlisted), `market_value_copper` (INTEGER, copper; market value, cheapest 15% of units, or null), `median_copper` (INTEGER, copper; median price, or null), `quantity` (INTEGER, listed units), `auctions` (INTEGER, auctions for this row), `change_24_percent` (REAL, percent; 24-hour price change), `sold_per_day` (REAL, units/day; TSM sales per day, region-wide estimate), `sale_rate` (REAL; TSM sale rate), `avg_sale_copper` (INTEGER, copper; TSM average sale price, or null), `url` (TEXT; Umbral Market item page URL).
- `history` — Daily price history for the chosen house, one row per item per listed day (no variants). Columns: `item_id` (INTEGER, item id), `day_ts` (INTEGER, unix seconds; day start, 00:00 UTC), `date` (TEXT; day, YYYY-MM-DD UTC), `min_price_copper` (INTEGER, copper; lowest price that day, or null), `market_value_copper` (INTEGER, copper; daily market value, integer copper rounded from the daily average, or null), `median_copper` (INTEGER, copper; daily median, integer copper rounded from the daily average, or null), `quantity` (REAL; daily listed quantity average, or null).
- `recipes` — All profession recipes (global, not house-scoped). Columns: `recipe_id` (INTEGER; Blizzard recipe id, or null), `spell` (INTEGER; recipe spell id), `name` (TEXT; recipe name), `profession` (TEXT; profession key, e.g. alchemy), `product_id` (INTEGER; item id it makes, or null for enchants and similar), `product_quantity` (INTEGER; units produced per craft, or null when product_id is null), `skill` (INTEGER; skill needed, or null), `yellow` (INTEGER; skill level where the recipe turns yellow, or null), `grey` (INTEGER; skill level where the recipe turns grey, or null), `taught_by` (TEXT; JSON array of item ids that teach the recipe, [] = trainer).
- `recipe_materials` — Materials of each recipe, joined to recipes on spell. Columns: `spell` (INTEGER; recipe spell id, join to recipes.spell), `item_id` (INTEGER; material item id), `quantity` (INTEGER; units needed per craft).
- `vendor_prices` — Curated vendor-sold crafting materials at base vendor prices (actual vendors vary about 10%, reputation discounts are not applied). Columns: `item_id` (INTEGER, item id), `name` (TEXT, item name), `bundle_price_copper` (INTEGER, copper; vendor price for one whole bundle), `bundle_size` (INTEGER; units in one vendor bundle), `unit_price_copper` (REAL, copper; base price per unit, bundle_price_copper / bundle_size).
- `cooldowns` — Crafting cooldowns by recipe spell (shared-transmute group members share one timer). Columns: `spell_id` (INTEGER; recipe spell id, join to recipes.spell), `recipe_name` (TEXT; recipe name), `product_item_id` (INTEGER; item id the recipe makes), `profession` (TEXT; profession key), `cooldown_minutes` (INTEGER, minutes; cooldown duration), `cooldown_hours` (REAL, hours; cooldown duration), `cooldown_group` (TEXT; shared cooldown group id, or null for an individual timer), `source` (TEXT; source URL for the curated entry), `source_date` (TEXT; date the source was checked, YYYY-MM-DD).
- `houses` — Auction houses of the region, one row per faction per realm type (rows with house_id null are reserved/empty). Columns: `region` (TEXT; region eu/us), `set` (TEXT; set letter), `label` (TEXT; realm type label), `realm` (TEXT; realm slug normal/pvp/rp/rppvp, or null for the reserved set), `faction` (TEXT; alliance, horde or neutral, Blackwater), `house_id` (INTEGER; house id, or null when the set has none for this faction), `listings` (INTEGER; auctions in the last scan, or null), `n_items` (INTEGER; distinct items in the last scan, or null), `empty` (INTEGER; 1 when the realm type is empty, else 0), `published_at_unix` (INTEGER, unix seconds; publish time of this set, or null).

Money is integer copper in the `*_copper` columns — including the daily `history` market value and median, which are integer copper rounded from the daily averages. The exceptions are noted in the schema: `history.quantity` is a REAL daily average, vendor `unit_price_copper` is a REAL base price per unit that may be fractional, and the percentage and rate columns (`change_24_percent`, `sold_per_day`, `sale_rate`) are REAL.

### `umbral_query` — one careful read-only question of one house

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `sql` | string | Yes | One read-only `SELECT` (or `WITH ... SELECT`) statement against the `umbral_schema` tables; at most one trailing semicolon |
| `region` / `realm` / `faction` | string | No | Market selection as above; the data described is the chosen house's (recipes, vendor prices, and cooldowns are global/curated) |

The result reports `columns` (the result column names), `rows` (one array per row, values in column order), `row_count`, `truncated`, and `item_url` — the item-page pattern `https://umbralmarket.com/forever/item/{id}` for building links from ids in your rows — inside the usual market, freshness, and attribution metadata. Limits, all enforced by the server:

- One statement only: a single `SELECT` or `WITH ... SELECT`. Anything else — a second statement, a data-changing statement, or the file and database commands `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, and `load_extension` (including as quoted identifiers or `pragma_*` functions) — is refused before it runs with `query_rejected`. Keywords inside string literals and comments are harmless; the same words as code are not.
- 5 seconds maximum per query; a query stopped by the timeout fails with `query_timeout` rather than returning a partial answer.
- At most 2 queries run at once server-wide; others wait their turn.
- At most 200 rows come back, and a whole result is at most 60,000 characters. Rows are limited inside the query execution itself by wrapping the statement, so at most about 200 rows are ever materialized whatever the statement's shape; strings over the cut length are shortened and blobs are replaced by a `<blob N bytes>` placeholder, and when any of these cuts happen the result says so with `truncated: true` instead of failing.
- At most 512 MB of memory (`max_memory_mb` in the `umbral_schema` limits): a watchdog thread inside the query child polls memory use and kills the query past the limit, failing it with `query_failed`. SQLite's own temporary storage is forced in-memory, so even large sorts and groupings write nothing to disk.

A statement that passes the guard but fails while reading (for example a wrong column name) fails with `query_failed` and SQLite's message; the hint on refusals points back to `umbral_schema`. Nothing a query does can change the data, write a file, or outlive its timeout — see the [query isolation decision record](adr/0003-query-isolation.md).

Data by [Umbral Market](https://umbralmarket.com/forever).
