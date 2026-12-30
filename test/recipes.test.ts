import { describe, expect, test } from "bun:test";

import { recipesTool } from "../src/tools/recipes.ts";
import { errorOf, FakeUpstream, makeDeps, pageOf, rowsOf } from "./fake-upstream.ts";

describe("umbral_recipes", () => {
  test("filters by reagent, product and profession with recipe details and global scope", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);

    const byReagent = await recipesTool.handler(deps, { reagent: 12360 });
    expect(byReagent.reagent_id).toBe(12360);
    expect(byReagent.market).toBe("global");
    expect(byReagent.published_at).toBeNull();
    expect(byReagent).not.toHaveProperty("stale");
    const rows = rowsOf(byReagent);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe("Thorium Poleaxe");
    expect(rows[0]?.product).toEqual({
      id: 250615,
      url: "https://umbralmarket.com/forever/item/250615",
      name: null,
    });
    expect(rows[0]?.product_quantity).toBe(1);
    expect(rows[0]?.materials).toEqual([
      { id: 12360, url: "https://umbralmarket.com/forever/item/12360", name: null, quantity: 4 },
      { id: 12809, url: "https://umbralmarket.com/forever/item/12809", name: null, quantity: 2 },
    ]);
    expect(rows[0]?.taught_by).toEqual([
      { id: 4499, url: "https://umbralmarket.com/forever/item/4499", name: null },
    ]);
    expect(rows[0]?.skill).toBe(260);

    const byProduct = await recipesTool.handler(deps, { product: 250615 });
    expect(byProduct.product_id).toBe(250615);
    expect(rowsOf(byProduct)).toHaveLength(1);
    const byProfession = await recipesTool.handler(deps, { profession: "Alchemy" });
    const potion = rowsOf(byProfession)[0] as Record<string, unknown>;
    expect(potion?.product).toBeNull();
    expect(potion?.recipe_id).toBeNull();
    const combined = await recipesTool.handler(deps, {
      profession: "blacksmithing",
      reagent: 12809,
    });
    expect(rowsOf(combined)).toHaveLength(1);
    const none = await recipesTool.handler(deps, { profession: "fishing" });
    expect(pageOf(none).total).toBe(0);
  });

  test("resolves reagent and product by exact case-insensitive name via global search, with no market", async () => {
    const client = new FakeUpstream();
    client.searchItems = [...client.searchItems, { id: 250615, name: "Thorium Poleaxe", q: 3 }];
    const deps = makeDeps(client);

    const byReagent = await recipesTool.handler(deps, { reagent: "thorium bar" });
    expect(byReagent.reagent_id).toBe(12809);
    expect(rowsOf(byReagent)).toHaveLength(1);
    expect(rowsOf(byReagent)[0]?.name).toBe("Thorium Poleaxe");

    const byProduct = await recipesTool.handler(deps, { product: "THORIUM POLEAXE" });
    expect(byProduct.product_id).toBe(250615);
    expect(rowsOf(byProduct)).toHaveLength(1);

    const byBriefExample = await recipesTool.handler(deps, { product: "Arcanite Bar" });
    expect(byBriefExample.product_id).toBe(12360);
    expect(pageOf(byBriefExample).total).toBe(0);
  });

  test("refuses ambiguous reagent/product names with candidates and never picks", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const partial = await errorOf(recipesTool.handler(deps, { reagent: "thorium" }));
    expect(partial.code).toBe("ambiguous_item");
    expect(partial.candidates?.map((c) => c.id)).toEqual([12809, 12810]);

    client.searchItems = [
      { id: 1, name: "Twin Blade", q: 3 },
      { id: 2, name: "Twin Blade", q: 3 },
    ];
    const duplicate = await errorOf(recipesTool.handler(deps, { product: "twin blade" }));
    expect(duplicate.code).toBe("ambiguous_item");
    expect(duplicate.candidates?.map((c) => c.id)).toEqual([1, 2]);
  });

  test("1-character product/reagent names fail validation before any search call", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const byProduct = await errorOf(recipesTool.handler(deps, { product: "a" }));
    expect(byProduct.code).toBe("validation");
    expect(byProduct.message).toContain("at least 2");
    const byReagent = await errorOf(recipesTool.handler(deps, { reagent: "b" }));
    expect(byReagent.code).toBe("validation");
    expect(byReagent.message).toContain("at least 2");
    expect(client.calls).toEqual([]);
  });

  test("unknown reagent/product names are not_found suggesting umbral_search", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const err = await errorOf(recipesTool.handler(deps, { reagent: "zzzz-nonexistent" }));
    expect(err.code).toBe("not_found");
    expect(err.hint).toContain("umbral_search");
    const errProduct = await errorOf(recipesTool.handler(deps, { product: "zzzz-nonexistent" }));
    expect(errProduct.code).toBe("not_found");
    expect(errProduct.hint).toContain("umbral_search");
  });

  test("an unknown profession is a validation error listing the supported values", async () => {
    const client = new FakeUpstream();
    const deps = makeDeps(client);
    const err = await errorOf(recipesTool.handler(deps, { profession: "bogus" }));
    expect(err.code).toBe("validation");
    expect(err.message).toContain("blacksmithing");
  });
});
