---
okf_version: "0.2"
type: ArchitectureDecisionRecord
title: "0002 — Pricing Rules for Crafting and Price Answers"
tier: master
generated: { by: "agent/docs-engineer", at: 2026-12-29T23:04:06Z }
sources: [{ id: fees, resource: ../../src/analysis/fees.ts }, { id: engine, resource: ../../src/analysis/engine.ts }, { id: planner, resource: ../../src/analysis/planner.ts }, { id: thin, resource: ../../src/analysis/thin.ts }, { id: vendor, resource: ../../src/data/vendor.ts }, { id: cooldowns, resource: ../../src/data/cooldowns.ts }, { id: crafting-tools-test, resource: ../../test/crafting-tools.test.ts }, { id: crafting-profit-test, resource: ../../test/crafting-profit.test.ts }, { id: auction-houses, resource: https://umbralmarket.com/forever/auction-houses }]
status: stable
stale_after: 2027-12-29
---

# 0002 — Pricing Rules for Crafting and Price Answers

## Context

The crafting and price tools (`umbral_craft_cost`, `umbral_shopping_list`, `umbral_crafting_profit`, `umbral_price_check`) turn one house's listings, the recipe list, and two curated lists (vendor prices and crafting cooldowns) into buying and selling answers. Those answers are only trustworthy if every price, fee, and unknown follows the same stated rules everywhere — a total that quietly treats a missing price as zero, or a profit that forgets the auction cut, is worse than no answer. This record states the rules the code implements; the worked example on the guides page uses the exact numbers of the test named in that page's sources.

## Decision

### Price basis and the plain row

- Every house price comes from the item's plain (un-suffixed) listing row, chosen by `price_basis`: `market` (the default) uses market value, `lowest` uses the lowest buyout, and `median` uses the median. `price_basis` prices both buying and, in `umbral_crafting_profit`, selling.
- An item listed only with suffixes has no single house price. It can still be priced by a caller override or a vendor entry; otherwise it is unknown, never guessed from a variant.
- A caller-supplied `price_overrides` price (in copper, per unit) wins over vendor, house, and craft prices for that item, and is labelled `override`.

### Cheapest source, and unknown is never zero

- An override price, if given for an item, is used as is: it wins outright and is not compared by price, even when another source would be cheaper. Otherwise, for each material the cheapest complete source wins, comparing: the prorated vendor cost, buying at the house basis price, and crafting the item (when the settings allow it). In `umbral_price_check` the same applies: an override as is, otherwise the vendor total against the house total.
- A price that cannot be determined is `unknown`: its cost is `null`, never zero. Crafting totals that contain an unknown are `null` with `complete: false`. `umbral_price_check` instead sums only the prices it knows (`known_total`) and lists the rest as `unpriced`. `umbral_crafting_profit` does not rank a recipe whose product or materials are unpriced; it counts it under `excluded` instead.

### Auction cut and profit

- Selling proceeds are reduced by the selling house's cut: 5% in Alliance and Horde houses, 15% in the neutral Blackwater house. The cut is price × percent ÷ 100 rounded down to whole copper. Umbral states the cut rounds down; this rounding has not been confirmed with an odd-price sale in game. The refundable deposit is never subtracted.
- Profit figures are per craft: `proceeds` is the after-cut value of selling the whole yield at the unit `product_price`, and `profit` is proceeds minus the per-craft material cost. `margin_percent` is profit divided by after-cut proceeds. `daily_potential` is per-unit profit × sales per day; it ignores cooldowns, so a cooldown craft can be made far less often than it sells.

### Vendor prices: base prices, whole packs

- Vendor entries are a curated list — an item is vendor-sold only when the source data lists it as such, not merely because it carries a purchase price. Prices are base vendor prices per bundle. The user checked six of them in game on 2026-12-29 and found Honored standing pays 10% less; the server does not apply that discount, and vendor results say so.
- Vendors sell whole packs (`bundle_size` units for the bundle price). Line `cost` and totals are prorated per unit, rounded to the nearest copper, and labelled `estimated_prorated` when prorating is needed. `buy_quantity` rounds up to whole packs and `checkout_cost` is what those packs actually cost; `total_checkout_cost` is the total with vendor lines at checkout cost instead of prorated cost.

### Demand, leftovers, intermediates, cooldowns, and loops

- Demand for an item merges before it is decided: requested units and every recipe that needs the item are summed once, shared materials are bought once, and crafts round up to whole yields once on the combined demand.
- Crafting more than wanted leaves a `leftover_quantity`, which covers later demand for the same item before anything more is bought or crafted.
- By default (`intermediates: "same"`) an intermediate is crafted only by a recipe from the same profession as the recipe consuming it; `"none"` buys intermediates instead, and `"any"` allows any profession. The product asked for is always crafted as the top recipe. Demand a same-profession craft cannot serve is bought, unless an earlier leftover already covers it.
- Cooldown products are bought, never crafted as intermediates, and cooldown recipes are not used to make intermediates either. A cooldown product asked for directly can still be the top craft. If a cooldown material has no buy, vendor, or override price, it is `unknown` (`cooldown_must_be_bought`). Cooldown marks follow the recipe, not the item in the abstract: a craft line is marked only when its own recipe has a cooldown, and a bought item only when every recipe making it has one; marks carry `cooldown_minutes` together with `cooldown_hours`.
- Recipe loops terminate instead of recursing forever: an item already being made further up the same chain is not crafted again along that path — it is bought directly where a price exists, or reported `unknown` (`loop`). A depth cap backs this up.

### Thin markets in the ranking

- `umbral_crafting_profit` skips thin markets by default: a product selling under 1 per day, a product whose sales figure is unknown, or a product listed on fewer than 7 of the last 14 days. Both thresholds are adjustable (`min_sold_per_day`, default 1; `min_listed_days`, default 7, maximum 14); setting `min_sold_per_day` to 0 also admits unknown sales figures, shown as `null`. Every skip is counted per rule in `excluded`, alongside the other exclusion reasons, so a short ranking explains itself. Sales-per-day figures are region-wide estimates, and listed days count days with a quantity above zero in the house history.

### Listings are offers, not sales

- House prices and `listed_quantity` describe current listings — offers, not completed sales. Wanting more units than are listed still prices every wanted unit at the basis price and adds a `quantity_exceeds_listed` warning, rather than refusing or capping the amount — compared on the item's total bought quantity across the whole cost tree or list, so each buy line for an over-demanded item warns, not just the line that crosses the count. Profit proceeds likewise assume the whole yield sells at the basis price; they are an estimate, not a promise.

## Consequences

- Every total can be re-added by hand from its lines, and every gap is labelled (`unknown`, `complete: false`, `unpriced`, or a counted `excluded` rule) instead of being silently absorbed.
- Answers are only as fresh as the house snapshot behind them, and vendor figures are base-price estimates until reputation pricing is modelled.
- The one unconfirmed rule is the auction cut's rounding on odd prices; if an in-game odd-price sale contradicts rounding down, this record and `src/analysis/fees.ts` change together.
