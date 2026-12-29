# Contributing

Umbral MCP is in development. The server is being built step by step, and this repository's documentation is being filled in as behaviour is verified — please check whether a claim is documented as planned or as verified before relying on it.

## Ways to Help

- **Report problems and surprises.** If an answer looks wrong, incomplete, or confusing, open an issue describing the question you asked, the market you chose, and what you expected to see.
- **Improve the documentation.** The [wiki curriculum map](wiki/index.md) explains what each page will cover. Docs improvements are welcome, especially corrections that keep planned behaviour clearly separate from verified behaviour.
- **Check answers against the source.** Prices and histories can be spot-checked on the Umbral Market website. Report any mismatch with the market and publish time shown in the result.

## Funding

Support the project and its upstream dependencies via [thanks.dev](https://thanks.dev/u/gh/meyverick), the [GitHub Sponsors page for meyverick](https://github.com/sponsors/meyverick), or the funding ledger in [.github/FUNDING.yml](.github/FUNDING.yml). The full dependency list with upstream funding links is in [DEPENDENCIES.md](DEPENDENCIES.md).

## Data Credit Rules

Auction house data comes from Umbral Market, whose terms require a visible credit with a link. Any change that touches results or documentation must keep that credit intact:

- Show [Data by Umbral Market](https://umbralmarket.com/forever) as a visible link wherever its data is presented.
- Link item names back to their Umbral Market pages where items are shown.
- Do not commit captured market datasets, and do not republish Umbral Market data as a price feed or a mirror.

## Documentation Conventions

- README files are non-technical spotlights for everyday readers: no code blocks, commands, or setup tables. Practical steps belong in the wiki.
- Wiki pages carry OKF v0.2 frontmatter and are written in progressive tiers, from beginner to master.
- Document only behaviour verified against the working server, its tests, or the cited design. Mark anything unverified as planned or pending instead of stating it as fact.
