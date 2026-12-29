// Curated crafting cooldowns (design decision 8).
//
// Source: Forever Insights, "Recipes with a cooldown"
// (https://foreverinsights.gg/insights/snapshots/crafting-cooldowns),
// built from WoW Forever client 1.60.1.71542 data and checked
// 2026-12-20. Durations below are that snapshot's values — NOT Classic
// 96h/48h/24h. Server behaviour for these timers has not been tested in
// game. Every spell id and product id was additionally cross-checked
// against the live Umbral /recipes list on 2026-12-29 (one request);
// `scripts/verify-curated.ts` repeats that check.
//
// Only production RECIPE cooldowns are listed. Production-tool use
// timers are deliberately absent: the Salt Shaker's 71h timer applies
// when USING the tool to refine salt, not when crafting the Salt
// Shaker itself (the engineering recipe that makes item 15846 has no
// production cooldown), so it must not mark that recipe.
//
// Shared transmutes share one timer: starting any recipe in
// SHARED_TRANSMUTE_GROUP puts the whole group on cooldown for the
// duration of the recipe used. Mooncloth and the two 1-hour metal
// transmutes have individual timers (`group: null`).

export interface CooldownEntry {
  /** Recipe spell id (the `spell` field of /recipes). */
  spellId: number;
  /** Recipe name as listed by /recipes. */
  recipeName: string;
  /** Item id the recipe makes. */
  productItemId: number;
  profession: string;
  cooldownMinutes: number;
  /** Shared cooldown group id, or null for an individual timer. */
  group: string | null;
  source: string;
  /** ISO date (YYYY-MM-DD) the source snapshot was checked. */
  sourceDate: string;
}

const SOURCE = "https://foreverinsights.gg/insights/snapshots/crafting-cooldowns";
const CHECKED = "2026-12-20";
export const SHARED_TRANSMUTE_GROUP = "shared-transmute";

function entry(
  spellId: number,
  recipeName: string,
  productItemId: number,
  profession: string,
  cooldownMinutes: number,
  group: string | null,
): CooldownEntry {
  return {
    spellId,
    recipeName,
    productItemId,
    profession,
    cooldownMinutes,
    group,
    source: SOURCE,
    sourceDate: CHECKED,
  };
}

export const COOLDOWN_ENTRIES: readonly CooldownEntry[] = [
  entry(18560, "Mooncloth", 14342, "tailoring", 95 * 60, null),
  // Shared transmute group (alchemy).
  entry(17187, "Transmute: Arcanite", 12360, "alchemy", 47 * 60, SHARED_TRANSMUTE_GROUP),
  entry(1317279, "Transmute: Legionite", 251290, "alchemy", 47 * 60, SHARED_TRANSMUTE_GROUP),
  entry(17559, "Transmute: Air to Fire", 7078, "alchemy", 23 * 60, SHARED_TRANSMUTE_GROUP),
  entry(17566, "Transmute: Earth to Life", 12803, "alchemy", 23 * 60, SHARED_TRANSMUTE_GROUP),
  entry(17561, "Transmute: Earth to Water", 7080, "alchemy", 23 * 60, SHARED_TRANSMUTE_GROUP),
  entry(17560, "Transmute: Fire to Earth", 7076, "alchemy", 23 * 60, SHARED_TRANSMUTE_GROUP),
  entry(17565, "Transmute: Life to Earth", 7076, "alchemy", 23 * 60, SHARED_TRANSMUTE_GROUP),
  entry(17563, "Transmute: Undeath to Water", 7080, "alchemy", 23 * 60, SHARED_TRANSMUTE_GROUP),
  entry(17562, "Transmute: Water to Air", 7082, "alchemy", 23 * 60, SHARED_TRANSMUTE_GROUP),
  entry(17564, "Transmute: Water to Undeath", 12808, "alchemy", 23 * 60, SHARED_TRANSMUTE_GROUP),
  entry(22430, "Refined Scale of Onyxia", 17967, "alchemy", 2 * 60, SHARED_TRANSMUTE_GROUP),
  entry(25146, "Transmute: Elemental Fire", 7068, "alchemy", 10, SHARED_TRANSMUTE_GROUP),
  // Individual 1-hour metal transmutes.
  entry(11479, "Transmute: Iron to Gold", 3577, "alchemy", 60, null),
  entry(11480, "Transmute: Mithril to Truesilver", 6037, "alchemy", 60, null),
];

export const COOLDOWN_BY_SPELL: ReadonlyMap<number, CooldownEntry> = new Map(
  COOLDOWN_ENTRIES.map((entry) => [entry.spellId, entry]),
);

const byProduct = new Map<number, CooldownEntry[]>();
for (const entry of COOLDOWN_ENTRIES) {
  const list = byProduct.get(entry.productItemId) ?? [];
  list.push(entry);
  byProduct.set(entry.productItemId, list);
}
for (const list of byProduct.values()) list.sort((a, b) => a.spellId - b.spellId);

export function cooldownForSpell(spellId: number): CooldownEntry | undefined {
  return COOLDOWN_BY_SPELL.get(spellId);
}

/** Cooldown entry for a product item (lowest spell id when several recipes make it). */
export function cooldownForProduct(productItemId: number): CooldownEntry | undefined {
  return byProduct.get(productItemId)?.[0];
}

export function hasCooldownProduct(productItemId: number): boolean {
  return byProduct.has(productItemId);
}
