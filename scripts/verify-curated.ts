// Maintainer verification for the curated lists in src/data/.
// NOT shipped (package.json `files` is ["src"]) and never run by tests:
// unit tests stay offline. Run manually: `bun scripts/verify-curated.ts`
//
// Checks, paced and with one /recipes request per run:
//   - every vendor entry against Blizzard static item data: the id
//     exists, the English name matches, and purchase_price /
//     purchase_quantity match the entry. Forever namespace
//     (static-forever-eu) first; a Retail (static-eu) fallback is used
//     only when the English name still matches, and is reported.
//   - every cooldown entry against the Umbral /recipes list: the spell
//     exists there with the recorded name, product and profession.
//   - (informational) how many vendor entries are used as reagents.
//
// Credentials come from BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET and
// the access token is kept in memory only: neither is ever printed,
// logged or written anywhere. Exits non-zero when any check fails.

import { COOLDOWN_ENTRIES } from "../src/data/cooldowns.ts";
import { VENDOR_ENTRIES } from "../src/data/vendor.ts";
import { USER_AGENT } from "../src/version.ts";
const PACE_MS = 160;
const RECIPES_URL = "https://umbralmarket.com/api/forever/v1/recipes";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface BlizzardItem {
  id: number;
  // Retail static data nests the name by locale; Forever returns a plain string.
  name?: string | { en_GB?: string };
  purchase_price?: number;
  purchase_quantity?: number;
}

function englishName(item: BlizzardItem): string | null {
  if (typeof item.name === "string") return item.name;
  return item.name?.en_GB ?? null;
}

async function blizzardToken(): Promise<string> {
  const clientId = process.env.BLIZZARD_CLIENT_ID;
  const clientSecret = process.env.BLIZZARD_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET are not set in the environment (values are never printed).",
    );
  }
  const response = await fetch("https://oauth.battle.net/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
    },
    body: new URLSearchParams({ grant_type: "client_credentials" }),
  });
  if (!response.ok) {
    throw new Error(`Blizzard token request failed with HTTP ${response.status}.`);
  }
  const body = (await response.json()) as { access_token?: string };
  if (typeof body.access_token !== "string" || body.access_token.length === 0) {
    throw new Error("Blizzard token response carried no access token.");
  }
  return body.access_token;
}

async function blizzardItem(token: string, id: number, namespace: string): Promise<BlizzardItem | null> {
  const response = await fetch(
    `https://eu.api.blizzard.com/data/wow/item/${id}?namespace=${namespace}&locale=en_GB`,
    { headers: { Authorization: `Bearer ${token}`, "User-Agent": USER_AGENT } },
  );
  if (!response.ok) return null;
  return (await response.json()) as BlizzardItem;
}

interface RecipeRow {
  spell?: unknown;
  name?: unknown;
  product?: unknown;
  profession?: unknown;
  reagents?: unknown;
}

async function main(): Promise<number> {
  const failures: string[] = [];
  let retailFallbacks = 0;

  // --- Vendor entries vs Blizzard static item data -------------------
  const token = await blizzardToken();
  console.log(`vendor entries: ${VENDOR_ENTRIES.length}`);
  for (const entry of VENDOR_ENTRIES) {
    let item = await blizzardItem(token, entry.itemId, "static-forever-eu");
    let namespace = "static-forever-eu";
    if (item === null) {
      await sleep(PACE_MS);
      item = await blizzardItem(token, entry.itemId, "static-eu");
      namespace = "retail static-eu (fallback)";
      if (item !== null) retailFallbacks += 1;
    }
    if (item === null) {
      failures.push(`vendor ${entry.itemId} (${entry.name}): no Blizzard item in Forever or Retail data`);
      console.log(`FAIL vendor ${entry.itemId} ${entry.name}: missing from Blizzard data`);
    } else {
      const problems: string[] = [];
      if (item.id !== entry.itemId) problems.push(`id is ${String(item.id)}`);
      if (englishName(item) !== entry.name) {
        problems.push(`name is ${JSON.stringify(englishName(item))}, want ${JSON.stringify(entry.name)}`);
      }
      if (item.purchase_price !== entry.purchasePriceCopper) {
        problems.push(`purchase_price is ${String(item.purchase_price)}, want ${entry.purchasePriceCopper}`);
      }
      if (item.purchase_quantity !== entry.bundleSize) {
        problems.push(`purchase_quantity is ${String(item.purchase_quantity)}, want ${entry.bundleSize}`);
      }
      if (problems.length > 0) {
        failures.push(`vendor ${entry.itemId} (${entry.name}): ${problems.join("; ")}`);
        console.log(`FAIL vendor ${entry.itemId} ${entry.name} [${namespace}]: ${problems.join("; ")}`);
      } else {
        console.log(
          `OK   vendor ${entry.itemId} ${entry.name} ${entry.purchasePriceCopper}c/${entry.bundleSize} [${namespace}]`,
        );
      }
    }
    await sleep(PACE_MS);
  }

  // --- Cooldown entries vs the Umbral recipe list (one request) ------
  const recipesResponse = await fetch(RECIPES_URL, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json", "Accept-Encoding": "gzip" },
  });
  if (!recipesResponse.ok) {
    failures.push(`recipes request failed with HTTP ${recipesResponse.status}`);
    console.log(`FAIL recipes: HTTP ${recipesResponse.status}`);
  } else {
    const payload = (await recipesResponse.json()) as { recipes?: RecipeRow[] };
    const recipes = Array.isArray(payload.recipes) ? payload.recipes : [];
    const bySpell = new Map<number, RecipeRow>();
    const reagentIds = new Set<number>();
    for (const recipe of recipes) {
      if (typeof recipe.spell === "number") bySpell.set(recipe.spell, recipe);
      if (Array.isArray(recipe.reagents)) {
        for (const reagent of recipe.reagents) {
          if (Array.isArray(reagent) && typeof reagent[0] === "number") reagentIds.add(reagent[0]);
        }
      }
    }
    console.log(`recipes: ${recipes.length} loaded, ${reagentIds.size} distinct reagents`);
    console.log(`cooldown entries: ${COOLDOWN_ENTRIES.length}`);
    for (const entry of COOLDOWN_ENTRIES) {
      const recipe = bySpell.get(entry.spellId);
      if (!recipe) {
        failures.push(`cooldown spell ${entry.spellId} (${entry.recipeName}): not in /recipes`);
        console.log(`FAIL cooldown ${entry.recipeName} spell ${entry.spellId}: not in /recipes`);
        continue;
      }
      const problems: string[] = [];
      if (recipe.name !== entry.recipeName) {
        problems.push(`recipe name is ${JSON.stringify(recipe.name ?? null)}, want ${JSON.stringify(entry.recipeName)}`);
      }
      if (recipe.product !== entry.productItemId) {
        problems.push(`product is ${String(recipe.product)}, want ${entry.productItemId}`);
      }
      if (recipe.profession !== entry.profession) {
        problems.push(`profession is ${JSON.stringify(recipe.profession ?? null)}, want ${JSON.stringify(entry.profession)}`);
      }
      if (problems.length > 0) {
        failures.push(`cooldown ${entry.recipeName} spell ${entry.spellId}: ${problems.join("; ")}`);
        console.log(`FAIL cooldown ${entry.recipeName} spell ${entry.spellId}: ${problems.join("; ")}`);
      } else {
        console.log(
          `OK   cooldown ${entry.recipeName} spell ${entry.spellId} product ${entry.productItemId} ${entry.cooldownMinutes}min group=${entry.group ?? "individual"}`,
        );
      }
    }
    const unused = VENDOR_ENTRIES.filter((entry) => !reagentIds.has(entry.itemId));
    console.log(
      `vendor entries used as reagents: ${VENDOR_ENTRIES.length - unused.length}/${VENDOR_ENTRIES.length}` +
        (unused.length > 0 ? ` (unused: ${unused.map((e) => `${e.itemId} ${e.name}`).join(", ")})` : ""),
    );
  }

  console.log(`retail fallbacks used: ${retailFallbacks}`);
  if (failures.length > 0) {
    console.log(`RESULT: FAIL (${failures.length} failure(s))`);
    for (const failure of failures) console.log(`  - ${failure}`);
    return 1;
  }
  console.log("RESULT: PASS");
  return 0;
}

process.exit(await main());
