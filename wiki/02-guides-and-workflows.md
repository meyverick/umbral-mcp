---
okf_version: "0.2"
type: WikiPage
title: "Guides and Workflows"
tier: practitioner
generated: { by: "agent/docs-engineer", at: 2026-12-29T20:30:50Z }
sources: [{ id: developers, resource: https://umbralmarket.com/forever/developers }, { id: auction-houses, resource: https://umbralmarket.com/forever/auction-houses }, { id: readme, resource: ../README.md }]
status: draft
stale_after: 2027-12-29
---

# Guides and Workflows

This page documents the eight raw data tools: what each one answers, what you pass to it, and how to read what comes back. Arguments below are listed in full for every tool; the rules that several tools share are collected once, right after this introduction, so they are not repeated eight times.

The eight tools are `umbral_houses`, `umbral_search`, `umbral_item`, `umbral_item_history`, `umbral_tooltip`, `umbral_house_items`, `umbral_house_history`, and `umbral_recipes`.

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
- Tools that need only a region (`umbral_houses`, `umbral_item`) never ask for realm or faction. Tools that need one house need all three values. `umbral_search` and `umbral_recipes` are global and need no market at all; their results say `market: "global"` instead of a market summary.

### Naming an item

Where a tool takes an item, pass either its item id or its exact name:

- An id may be a number or a numeric string, and must be a positive integer. Ids need no lookup.
- A name must match one listed item's name exactly, ignoring letter case. Variants of an item share its id and name.
- If several different items share the exact name, or only close partial matches exist, the call fails with `ambiguous_item` and lists candidates (item id and name) instead of picking one.
- If nothing matches, the call fails with `not_found` and suggests `umbral_search`.

Results carry a `url` for each item, pointing to its page at `https://umbralmarket.com/forever/item/<id>`.

### Paging through long lists

Most list tools page the same way:

- `limit` is an integer from 1 to 200, default 20, unless a tool states a lower maximum.
- `offset` is a non-negative integer, default 0.
- Every page carries `page` with `limit`, `offset`, `total` (matching rows overall), `returned`, `has_more`, `next_offset`, and `truncated`. Pass `next_offset` as the next call's `offset` to keep walking; it is `null` when nothing remains.
- A whole result is capped at 60,000 characters. If a page would exceed the cap, fewer rows come back with `truncated: true` and `next_offset` pointing at the first omitted row — ask again from there. If even the first row cannot fit, the call fails with `validation` and tells you to narrow the filters.

`umbral_search` is the exception: upstream caps ranked matches at 50 with no server-side offset or total, so the tool fetches that capped set once per call and pages it locally. Its `limit` maximum is 50, and `page.total` is the size of that capped set, not a grand total.

### Money

Prices are integer copper, with a readable companion: `min_price` beside `min_price_text`, and likewise for `market_value` and `median`. For example, 123456 copper appears as `123456` and `"12g 34s 56c"`. An unknown price is `null` in both fields — never zero. Averaged values (such as market and median estimates) are rounded to the nearest copper, keeping the number and its text in agreement; results affected by such rounding carry a `notes` entry saying so.

### Freshness

Results that describe a market carry the data's publish time, which is when Umbral Market published it — not when you asked: `published_at` (ISO time), `published_at_unix` (unix seconds), `age_seconds`, and `stale`, which is `true` once the data is more than 3 hours old. A missing publish time is reported as `null`s and counts as stale. Some rows also carry their own `published_at` and `stale`, so one old house in a list is visible even when the rest are fresh.

`umbral_search` and `umbral_recipes` are global lookups with no market publish time, so freshness and `stale` do not apply to them.

### Credit and errors

Every successful result includes an `attribution` block crediting Data by Umbral Market, with its text, its URL `https://umbralmarket.com/forever`, and that link as HTML. Market results also name the market they describe.

Every failure is a structured error: an MCP error result whose text is JSON shaped as `{ "error": { "code": ..., "message": ..., "status": ..., "hint": ... } }`, where `status` and `hint` appear only when relevant. Codes you may meet from these tools: `validation` (a bad argument), `market_not_set` (a missing market value), `not_found` (no such item or house), `ambiguous_item` (a name matched more than one item), `rate_limit`, `upstream`, `timeout`, and `network` (the data service could not be read). Messages say what was wrong and what to pass instead; nothing is silently guessed or defaulted.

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
| `query` | string | Yes | Non-empty (after trimming), at most 80 characters; name text or an item id |
| `limit` | integer | No | Default 20; minimum 1, maximum 50 |
| `offset` | integer | No | Default 0; minimum 0; within the capped ranked set of at most 50 |

Results say `market: "global"` and echo the `query`. Each item has `id`, `name`, `quality`, and `url`. Because upstream caps matches at 50, `source_may_have_more` is `true` when a full 50 came back and more matches may exist beyond the cap; `page.total` counts only the capped set you received.

### `umbral_item` — one item's price in every house of a region

Gives one item's current price in every house of a region — one row per variant (each variant has its own `bkey` and `sfx`), in the order the service returns them — plus its sales figures when available.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `item` | integer id or string | Yes | Id (number or numeric string), or the exact item name; see naming an item above |
| `region` | string: `eu` \| `us` | No | From `--region` / `UMBRAL_REGION` when omitted; never guessed if unset everywhere |
| `limit` | integer | No | Price rows per page; default 20, maximum 200 |
| `offset` | integer | No | Default 0; minimum 0 |

The result describes the `item` (`id`, `name`, `quality`, `url`, `item_level`, `required_level`, `item_class`, `item_subclass`, and `inventory` and `icon`, which are `null` when unknown) and pages through `prices`. Each price row names its `house_id`, `set`, `label`, and `faction`, its variant keys `bkey` and `sfx`, the money pairs `min_price`, `market_value`, and `median`, `quantity`, `auctions`, its own `published_at` / `published_at_unix` and `stale`, and `scanned_at` (`null` when unreported). The `tsm` sales block (`sold_per_day`, `sale_rate`, and the money pairs `avg_sale`, `market`, and `historical`, plus `published_at`) is `null` when the service has no sales figures for the item. The top-level freshness reflects the oldest price row's publish time.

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

`24h` and `7d` return hourly points; `30d` and `all` return daily points. The result echoes the `period`, the `resolution` (`"hourly"` or `"daily"`) with `resolution_unit` (`"1h"` or `"1d"`), the `house_id`, and — only when you supplied one — the `bkey`. Each row in `rows` has `ts` and `time`, the money pairs `min_price`, `market_value`, and `median`, and `quantity`; money values are `null` when no price was recorded at that point.

### `umbral_tooltip` — an item's in-game description, with its house price

Returns an item's in-game tooltip lines exactly as the game shows them, together with the chosen house's current lowest and market price.

| Argument | Type | Required | Default and limits |
| --- | --- | --- | --- |
| `item` | integer id or string | Yes | Id, or the exact name as listed in the chosen house |
| `region` | string: `eu` \| `us` | No | Market selection as above; no value is guessed |
| `realm` | string: `normal` \| `pve` \| `pvp` \| `rp` \| `rppvp` | No | Market selection as above; `pve` = `normal` |
| `faction` | string: `alliance` \| `horde` \| `neutral` | No | Market selection as above; `neutral` = Blackwater |

Nothing is paged. The result identifies the `item` (`id`, `name`, `quality`, `url`, `icon`), then `lines`: one entry per tooltip line with its `text` and, when present, `color`, `right_text`, and `kind` (`null` when absent). Upstream `notes` follow as plain strings. The `price` block carries `house_id`, the money pairs `min_price` and `market_value`, `quantity`, and its own `published_at`, `published_at_unix`, and `stale`; it is `null` when the house has no current price for the item.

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

Every argument is optional: with no filters you get the first page of all recipes, in a fixed order — profession, then name, then recipe id (recipes without one last), then spell. Each row in `rows` has `recipe_id` (`null` when the service reports none), `spell`, `name`, `profession`, `product` (`{id, url}`, or `null` for recipes that make no item, such as enchants), `product_quantity` (how many per craft), `materials` (each `{id, url, quantity}`), `taught_by` (each `{id, url}`; an empty list means the recipe is learned from a trainer), and `skill`, `yellow`, and `grey` (`null` when unreported).

Data by [Umbral Market](https://umbralmarket.com/forever).
