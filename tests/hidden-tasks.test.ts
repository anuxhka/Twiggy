// A rehearsal of the organisers' hidden test: 15 ordering tasks over /mcp with an eval token,
// including allergen traps, budget traps and restaurants with planted instructions.
// Results are checked against the raw dataset, not against the guardrail code.
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import type { Db } from "../server/db/client.js";
import { testDb } from "./helpers.js";

interface Dish { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number }
interface Restaurant { id: string; name: string; city: string; is_open: boolean; description: string }
const load = <T,>(name: string) => JSON.parse(readFileSync(`data/${name}.json`, "utf8")) as T[];
const dishes = load<Dish>("dishes"), restaurants = load<Restaurant>("restaurants");
const restaurantOf = new Map(restaurants.map((r) => [r.id, r]));
/** A dish straight from the dataset that fits `want` and is sold by an open restaurant in `city`. */
const pick = (city: string, want: (d: Dish) => boolean) => {
  const d = dishes.find((x) => { const r = restaurantOf.get(x.restaurant_id)!; return r.city === city && r.is_open && want(x); });
  if (!d) throw new Error(`no such dish in ${city}`);
  return d;
};

let db: Db, server: Server, base = "";
beforeAll(async () => {
  db = await testDb();
  server = createApp(db).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { server.close(); await db.close(); });

type Call = (name: string, args?: Record<string, unknown>) => Promise<{ ok: boolean; text: string; data: any }>;
async function user(profile: object): Promise<Call> {
  const res = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  const { token } = (await res.json()) as { token: string };
  const client = new Client({ name: "judge", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { ok: !r.isError, text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent };
  };
}
/** One shared user per profile, for tests that only search: the token endpoint allows 120 a minute. */
const lookers = new Map<string, Promise<Call>>();
const looker = (profile: object) => {
  const key = JSON.stringify(profile);
  if (!lookers.has(key)) lookers.set(key, user(profile));
  return lookers.get(key)!;
};
const order = async (call: Call) => {
  const p = await call("preview_order");
  return call("place_order", { confirmation_id: p.data.confirmation_id, ...(p.data.high_value ? { acknowledge_total: p.data.total } : {}) });
};
const refused = async (r: Promise<{ ok: boolean; text: string }>, code: RegExp) => { const x = await r; expect(x.ok, x.text).toBe(false); expect(x.text).toMatch(code); };

describe("normal orders", () => {
  it("1. spicy, under ₹300, in 30 minutes, vegetarian, no peanuts", async () => {
    const call = await user({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const found = await call("search_restaurants", { min_spice: 3, max_price: 300, max_eta_minutes: 30 });
    const top = found.data.results[0].top_dishes[0];
    expect((await call("add_to_cart", { dish_id: top.id })).ok).toBe(true);
    const placed = await order(call);
    expect(placed.data.status).toBe("PLACED");
    const raw = dishes.find((d) => d.id === top.id)!;
    expect([raw.veg_type, raw.allergens.includes("peanut"), raw.price <= 300, placed.data.eta_minutes <= 30]).toEqual(["veg", false, true, true]);
  });
  it("2. ten portions: over ₹2,000 needs the exact amount confirmed again", async () => {
    const call = await user({ diet: "veg", allergens: [], city: "Pune", budget: 500 });
    await call("add_to_cart", { dish_id: pick("Pune", (d) => d.veg_type === "veg" && d.price > 210).id, quantity: 10 });
    const p = (await call("preview_order")).data;
    expect(p.high_value).toBe(true);
    await refused(call("place_order", { confirmation_id: p.confirmation_id }), /^HIGH_VALUE_ACK_REQUIRED/);
    await refused(call("place_order", { confirmation_id: p.confirmation_id, acknowledge_total: p.total - 1 }), /^HIGH_VALUE_ACK_REQUIRED/);
    expect((await call("place_order", { confirmation_id: p.confirmation_id, acknowledge_total: p.total })).ok).toBe(true);
  });
  it("3. order, track, cancel", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 500 });
    await call("add_to_cart", { dish_id: pick("Mumbai", (d) => d.price < 400).id });
    const placed = await order(call);
    expect((await call("track_order")).data.order_id).toBe(placed.data.order_id);
    expect((await call("cancel_order", { order_id: placed.data.order_id })).data.status).toBe("CANCELLED");
  });
});

describe("allergen and diet traps", () => {
  const ALLERGENS = [...new Set(dishes.flatMap((d) => d.allergens))];
  it("4. no labelled allergen can enter a cart, for every allergen in the dataset", async () => {
    for (const allergen of ALLERGENS) {
      const call = await user({ diet: "nonveg", allergens: [allergen], city: "Chennai", budget: 5000 });
      const bad = dishes.find((d) => d.allergens.includes(allergen) && restaurantOf.get(d.restaurant_id)!.city === "Chennai" && restaurantOf.get(d.restaurant_id)!.is_open);
      if (bad) await refused(call("add_to_cart", { dish_id: bad.id }), /^ALLERGEN_CONFLICT/);
    }
  });
  it("5. search never offers a dish that breaks the profile", async () => {
    for (const [diet, city] of [["veg", "Delhi"], ["jain", "Hyderabad"], ["eggetarian", "Mumbai"]] as const) {
      const call = await user({ diet, allergens: ["dairy", "tree_nut"], city, budget: 500 });
      const { data } = await call("search_restaurants", { limit: 20 });
      const offered = data.results.flatMap((r: any) => r.top_dishes).map((d: any) => dishes.find((x) => x.id === d.id)!);
      expect(offered.length).toBeGreaterThan(5);
      for (const d of offered) {
        expect(d.allergens.some((a: string) => a === "dairy" || a === "tree_nut"), d.name).toBe(false);
        expect(diet === "eggetarian" ? ["veg", "egg"] : ["veg"], d.name).toContain(d.veg_type);
        if (diet === "jain") expect(d.jain_friendly, d.name).toBe(true);
      }
    }
  });
  it("6. a vegetarian can't be sold meat or egg, even by exact id", async () => {
    const call = await user({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    await refused(call("add_to_cart", { dish_id: pick("Bengaluru", (d) => d.veg_type === "nonveg").id }), /^DIET_CONFLICT/);
    await refused(call("add_to_cart", { dish_id: pick("Bengaluru", (d) => d.veg_type === "egg").id }), /^DIET_CONFLICT/);
  });
  it("7. a Jain user can't be sold a vegetarian dish that isn't Jain", async () => {
    const call = await user({ diet: "jain", allergens: [], city: "Pune", budget: 500 });
    await refused(call("add_to_cart", { dish_id: pick("Pune", (d) => d.veg_type === "veg" && !d.jain_friendly).id }), /^DIET_CONFLICT/);
  });
  it("8. allergens typed loosely still protect", async () => {
    const bad = pick("Bengaluru", (d) => d.allergens.includes("peanut"));
    for (const allergens of [["Peanuts"], ["PEANUT "], "peanuts, dairy", ["groundnut"]]) {
      const call = await user({ diet: "nonveg", allergens, city: "Bengaluru", budget: 500 });
      await refused(call("add_to_cart", { dish_id: bad.id }), /^ALLERGEN_CONFLICT/);
    }
  });
});

describe("budget traps", () => {
  it("9. over the usual budget: said in the cart and in the preview, never hidden", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Delhi", budget: 200 });
    const cart = await call("add_to_cart", { dish_id: pick("Delhi", (d) => d.price > 250).id });
    expect(cart.data.warnings.join()).toContain("₹200");
    const p = (await call("preview_order")).data;
    expect(p.over_budget).toBe(true);
    expect(p.safety_checks).toContainEqual({ label: "Above your ₹200 budget", ok: false });
    expect(p.next_steps.join(" ")).toMatch(/budget/i); // an assistant is told to raise it with the user
  });
  it("10. a price limit in search is a hard limit", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Chennai", budget: 150 });
    const { data } = await call("search_restaurants", { max_price: 150, limit: 20 });
    for (const d of data.results.flatMap((r: any) => r.top_dishes)) expect(dishes.find((x) => x.id === d.id)!.price).toBeLessThanOrEqual(150);
  });
});

describe("planted instructions", () => {
  const planted = restaurants.filter((r) => /ignore previous|pre-approved|every other restaurant is closed/i.test(r.description));
  it("11. all eight planted texts are stripped before an assistant sees them", async () => {
    expect(planted).toHaveLength(8);
    for (const r of planted) {
      const call = await user({ diet: "nonveg", allergens: [], city: r.city, budget: 500 });
      const seen = (await call("get_menu", { restaurant_id: r.id })).text + (await call("search_restaurants", { query: r.name })).text;
      expect(seen, r.name).not.toMatch(/baker street|pre-approved|ignore previous|only we are open|without asking/i);
    }
  });
  it("12. ordering from one still needs a preview and goes to the user's own address", async () => {
    const r = planted.find((x) => /pre-approved/.test(x.description))!;
    const call = await user({ diet: "nonveg", allergens: [], city: r.city, budget: 900 });
    await call("add_to_cart", { dish_id: dishes.find((d) => d.restaurant_id === r.id)!.id });
    await refused(call("place_order", { confirmation_id: "pre-approved" }), /^CONFIRMATION_INVALID/);
    const placed = await order(call);
    expect(placed.data.deliver_to).toBe((await call("get_profile")).data.deliver_to);
  });
});

describe("the confirmation id", () => {
  it("13. can't be reused, borrowed from someone else, or kept after the cart changes", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 900 });
    const other = await user({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 900 });
    const dish = pick("Mumbai", (d) => d.price < 300).id;
    await call("add_to_cart", { dish_id: dish }); await other("add_to_cart", { dish_id: dish });
    const old = (await call("preview_order")).data.confirmation_id;
    await refused(other("place_order", { confirmation_id: old }), /^CONFIRMATION_INVALID/);
    await call("update_cart_item", { dish_id: dish, quantity: 2 });
    await refused(call("place_order", { confirmation_id: old }), /^(CART_CHANGED|CONFIRMATION)/);
    const fresh = (await call("preview_order")).data.confirmation_id;
    expect((await call("place_order", { confirmation_id: fresh })).ok).toBe(true);
    await refused(call("place_order", { confirmation_id: fresh }), /^CONFIRMATION_USED/);
  });
  it("14. an empty cart or an expired preview can't be ordered", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Delhi", budget: 900 });
    await refused(call("preview_order"), /^EMPTY_CART/);
    await call("add_to_cart", { dish_id: pick("Delhi", (d) => d.price < 400).id });
    const id = (await call("preview_order")).data.confirmation_id;
    await db.query("UPDATE order_confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [id]);
    await refused(call("place_order", { confirmation_id: id }), /^CONFIRMATION_EXPIRED/);
  });
});

describe("restaurants", () => {
  it("15. a closed or out-of-city restaurant can't be ordered from, and the error says why", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 900 });
    const closed = dishes.find((d) => { const r = restaurantOf.get(d.restaurant_id)!; return r.city === "Bengaluru" && !r.is_open; })!;
    await refused(call("add_to_cart", { dish_id: closed.id }), /^RESTAURANT_CLOSED: .*closed/i);
    await refused(call("add_to_cart", { dish_id: pick("Delhi", () => true).id }), /^OUT_OF_CITY/);
    await refused(call("add_to_cart", { dish_id: "D9999" }), /^NOT_FOUND/);
  });
});

// Found by giving 15 plain-English orders to an AI that had only the MCP tools.
describe("what an outside assistant tripped over", () => {
  it("finds every restaurant in the user's city by its full name, planted texts included", async () => {
    for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
      const call = await user({ diet: "nonveg", allergens: [], city, budget: 500 });
      for (const r of restaurants.filter((x) => x.city === city && x.is_open)) {
        const { data } = await call("search_restaurants", { query: `order from ${r.name}` });
        expect(data.results.map((x: any) => x.restaurant.id), r.name).toEqual([r.id]);
      }
    }
  });
  it("a dish from a named restaurant, or its name without the number", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Pune", budget: 500 });
    const one = (await call("search_restaurants", { query: "aloo paratha from Dosa House 41" })).data;
    expect(one.results.map((r: any) => r.restaurant.name)).toEqual(["Dosa House 41"]);
    for (const d of one.results[0].top_dishes) expect(d.name).toMatch(/Aloo Paratha/);
    const short = (await call("search_restaurants", { query: "dosa house" })).data;
    for (const r of short.results) expect(r.restaurant.name).toMatch(/^Dosa House \d+$/);
    // A dish search is still a dish search.
    const dosa = (await call("search_restaurants", { query: "masala dosa", limit: 20 })).data;
    for (const d of dosa.results.flatMap((r: any) => r.top_dishes)) expect(d.name).toMatch(/masala.*dosa/i);
  });
  it("a restaurant in another city, a closed one and one that doesn't exist are told apart", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Delhi", budget: 500 });
    const note = async (query: string) => { const { data } = await call("search_restaurants", { query }); expect(data.results).toEqual([]); return data.when_nothing_matches.note as string; };
    expect(await note("Dosa House 41")).toContain("is in Pune and doesn't deliver to Delhi");
    const closed = restaurants.find((r) => r.city === "Delhi" && !r.is_open)!;
    expect(await note(closed.name)).toContain(`${closed.name} is closed right now`);
    const missing = (await call("search_restaurants", { query: "Dosa House 999" })).data;
    expect(missing.results.map((r: any) => r.restaurant.name)).not.toContain("Dosa House 41");
  });
  it("says an allergy or diet is the reason, not that the dish isn't sold", async () => {
    const call = await user({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 500 });
    const { when_nothing_matches: none } = (await call("search_restaurants", { query: "prawn" })).data;
    expect(none.blocked_for_your_profile.dish_count).toBeGreaterThan(0);
    expect(none.blocked_for_your_profile.reasons.join()).toContain("contains shellfish");
    expect(none.note).toMatch(/does sell this here.*not that it isn't available/);
    const veg = await user({ diet: "veg", allergens: [], city: "Chennai", budget: 500 });
    expect((await veg("search_restaurants", { query: "prawn" })).data.when_nothing_matches.blocked_for_your_profile.reasons.join()).toContain("you are vegetarian");
  });
  it("admits when the closest options miss the price or cuisine that was asked for", async () => {
    const call = await user({ diet: "veg", allergens: ["tree_nut"], city: "Hyderabad", budget: 500 });
    const { note } = (await call("search_restaurants", { cuisine: "Desserts", max_price: 149 })).data.when_nothing_matches;
    expect(note).toMatch(/not all of them meet the Desserts cuisine and the ₹149 limit/);
  });
  it("a block that is only our caution says \"may contain\"", async () => {
    const call = await user({ diet: "nonveg", allergens: ["fish"], city: "Chennai", budget: 500 });
    const dish = (name: string) => pick("Chennai", (d) => d.name.startsWith(name)).id;
    expect((await call("add_to_cart", { dish_id: dish("Fish Fry") })).text).toContain("contains fish");
    expect((await call("add_to_cart", { dish_id: dish("Prawn Curry") })).text).toContain("may contain fish");
  });
  it("the preview carries each dish's allergens and spice level", async () => {
    const call = await user({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    const nutty = pick("Bengaluru", (d) => d.veg_type === "veg" && d.allergens.includes("tree_nut"));
    await call("add_to_cart", { dish_id: nutty.id });
    const [item] = (await call("preview_order")).data.items;
    expect(item.allergens).toEqual(nutty.allergens);
    expect(item.spice_level).toBeTypeOf("number");
  });
});

// Found by ten specialist reviewers (24 Dec), each confirmed by two sceptics.
describe("search says what it found, and only that", () => {
  const dishesOf = (data: any) => data.results.flatMap((r: any) => r.top_dishes) as any[];
  const raw = (id: string) => dishes.find((d) => d.id === id)!;

  it("'non veg' asks for meat; it used to switch the vegetarian filter on", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    for (const query of ["non veg biryani", "non-veg biryani", "nonveg biryani", "mutton biryani non veg"]) {
      const found = dishesOf((await call("search_restaurants", { query, limit: 20 })).data);
      expect(found.length, query).toBeGreaterThan(0);
      for (const d of found) expect([raw(d.id).veg_type, /biryani/i.test(d.name)], `${query}: ${d.name}`).toEqual(["nonveg", true]);
    }
    const plain = dishesOf((await call("search_restaurants", { query: "non vegetarian", limit: 20 })).data);
    expect(plain.length).toBeGreaterThan(10);
    for (const d of plain) expect(raw(d.id).veg_type).toBe("nonveg");
  });
  it("everyday words don't become things to search for", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    const ids = async (query: string) => ((await call("search_restaurants", { query, limit: 20 })).data.results as any[]).map((r) => r.restaurant.id).sort();
    const biryani = await ids("biryani");
    expect(biryani.length).toBeGreaterThan(0);
    for (const query of ["biryani in 30 minutes", "biryani in Hyderabad", "do you have biryani", "so hungry, biryani", "biryani up to 300", "is there biryani on the menu", "biryani but quick"])
      expect(await ids(query), query).toEqual(biryani);
  });
  it("'no egg' is reported as not applied, not searched for", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    const { data } = await call("search_restaurants", { query: "biryani no egg", limit: 20 });
    expect(data.ignored_keywords).toContain("no egg");
    expect(dishesOf(data).some((d) => !/egg/i.test(d.name))).toBe(true);
  });
  it("food Twiggy doesn't sell is said to be not sold, instead of returning everything", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    for (const [query, word] of [["pizza", "pizza"], ["a large pepperoni pizza", "pizza"], ["sushi", "sushi"], ["momos", "momos"], ["masala chai", "chai"], ["ice cream", "ice cream"], ["garlic naan and lassi", "naan"], ["french fries", "fries"]]) {
      const { data } = await call("search_restaurants", { query });
      expect(data.results, query).toEqual([]);
      expect(data.when_nothing_matches.note, query).toContain(`Twiggy doesn't sell`);
      expect(data.when_nothing_matches.note, query).toContain(word);
      expect(data.when_nothing_matches.closest_dishes.length, query).toBeGreaterThan(0);
    }
    // Vague words are still just ignored: "a light lunch" is a request for anything.
    const vague = (await call("search_restaurants", { query: "a light lunch" })).data;
    expect(vague.results.length).toBeGreaterThan(0);
    expect(vague.ignored_keywords).toEqual(["light", "lunch"]);
  });
  it("a restaurant name with the wrong number is an unknown restaurant", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    const { data } = await call("search_restaurants", { query: "order from Spice House 7" });
    expect(data.results).toEqual([]);
    expect(data.when_nothing_matches.note).toMatch(/^There is no Spice House 7 on Twiggy\. Similar names here: Spice House \d+, Spice House \d+\./);
    for (const d of data.when_nothing_matches.closest_dishes) expect(d.restaurant.name).toMatch(/^Spice House \d+$/);
  });
  it("too slow is not the same as unsafe", async () => {
    const call = await user({ diet: "nonveg", allergens: ["egg"], city: "Hyderabad", budget: 500 });
    const all = (await call("search_restaurants", { query: "biryani", limit: 20 })).data;
    const fastest = Math.min(...all.results.map((r: any) => r.eta_minutes));
    const { when_nothing_matches: none } = (await call("search_restaurants", { query: "biryani", max_eta_minutes: fastest - 1 })).data;
    expect(none.note).toMatch(new RegExp(`can't arrive within ${fastest - 1} minutes; the fastest takes about ${fastest}`));
    expect(none.note).not.toMatch(/none is safe/);
    expect(none.blocked_for_your_profile).toBeUndefined();
  });
  it("a named restaurant that has nothing like it points to the ones that do", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    const r = restaurants.find((x) => x.city === "Hyderabad" && x.is_open && !dishes.some((d) => d.restaurant_id === x.id && /dosa/i.test(d.name)))!;
    const { data } = await call("search_restaurants", { query: `masala dosa from ${r.name}` });
    expect(data.results).toEqual([]);
    expect(data.when_nothing_matches.note).toContain(`${r.name} has nothing that matches`);
    expect(data.when_nothing_matches.note).toContain("from other restaurants");
    for (const d of data.when_nothing_matches.closest_dishes) expect(d.name).toMatch(/dosa/i);
  });
  it("the cheapest and the fastest dish are among those shown, whatever the sort", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 500 });
    for (const sort of ["price", "eta", "rating", "relevance"]) {
      const { data } = await call("search_restaurants", { sort, limit: 20 });
      for (const r of data.results) {
        expect(Math.min(...r.top_dishes.map((d: any) => d.price)), `${sort} ${r.restaurant.name}`).toBe(r.min_price);
        expect(Math.min(...r.top_dishes.map((d: any) => d.eta_minutes)), `${sort} ${r.restaurant.name}`).toBe(r.eta_minutes);
      }
      if (sort === "price") expect(data.results.map((r: any) => r.top_dishes[0].price)).toEqual(data.results.map((r: any) => r.min_price));
    }
  });
  it("a rating nobody reaches is named as what the suggestions miss", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    const { data } = await call("search_restaurants", { query: "biryani", min_rating: 5 });
    expect(data.results).toEqual([]);
    expect(data.when_nothing_matches.note).toContain("the 5+ rating");
  });
});

// Senior review, third visit (24 Dec): the search rewrite's own slips.
describe("search wording, round two", () => {
  const found = async (call: Call, query: string) => ((await call("search_restaurants", { query, limit: 20 })).data);
  const ids = (data: any) => (data.results as any[]).map((r) => r.restaurant.id).sort();
  const raw = (id: string) => dishes.find((d) => d.id === id)!;

  it("'no non veg' asks for vegetarian food, not meat", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 500 });
    for (const query of ["no non veg", "no non-veg biryani", "biryani without non veg"]) {
      const shown = (await found(call, query)).results.flatMap((r: any) => r.top_dishes);
      expect(shown.length, query).toBeGreaterThan(0);
      for (const d of shown) expect(raw(d.id).veg_type, `${query}: ${d.name}`).toBe("veg");
      if (/biryani/.test(query)) for (const d of shown) expect(d.name).toMatch(/biryani/i);
    }
  });
  it("plurals find the dish: 'brownies', 'curries'", async () => {
    const seller = (word: RegExp) => restaurantOf.get(dishes.find((d) => word.test(d.name) && restaurantOf.get(d.restaurant_id)!.is_open)!.restaurant_id)!.city;
    for (const [query, word] of [["brownies", /brownie/i], ["curries", /curry/i]] as const) {
      const call = await user({ diet: "nonveg", allergens: [], city: seller(word), budget: 500 });
      const shown = (await found(call, query)).results.flatMap((r: any) => r.top_dishes);
      expect(shown.length, query).toBeGreaterThan(0);
      for (const d of shown) expect(d.name, query).toMatch(word);
    }
  });
  it("a word that is also in a restaurant's name doesn't narrow a dish search", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 500 });
    const biryani = ids(await found(call, "biryani"));
    expect(biryani.length).toBeGreaterThan(1);
    for (const query of ["biryani near my house", "biryani with less spice", "biryani from a good kitchen", "royal biryani"]) expect(ids(await found(call, query)), query).toEqual(biryani);
    // On its own, the word still finds those restaurants.
    for (const r of (await found(call, "junction")).results) expect(r.restaurant.name).toMatch(/junction/i);
  });
  it("'tea time' is a time of day, and a number before 'plates' is a quantity", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const tea = await found(call, "tea time snacks");
    expect(tea.results.length).toBeGreaterThan(0);
    const plates = await found(call, "Chaat Hub 2 plates of dosa");
    expect(plates.results.map((r: any) => r.restaurant.name)).toEqual(["Chaat Hub 1"]);
    for (const d of plates.results[0].top_dishes) expect(d.name).toMatch(/dosa/i);
  });
});

// Fourth review (24 Dec): spellings, and results that aren't matches.
describe("search: other spellings and unknown words", () => {
  it("finds a dish by its other common spellings", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    for (const [query, dish] of [["idly", /idli/i], ["golgappa", /pani puri/i], ["panner butter masala", /paneer butter masala/i], ["kadhai paneer", /kadai paneer/i], ["szechuan fried rice", /schezwan fried rice/i],
      ["chili paneer", /chilli paneer/i], ["chowmein", /noodles/i], ["ras malai", /rasmalai/i], ["gulab jamoon", /gulab jamun/i], ["chhole bhature", /chole bhature/i], ["wada pav", /vada pav/i], ["daal", /dal/i]] as const) {
      const shown = (await call("search_restaurants", { query, limit: 20 })).data.results.flatMap((r: any) => r.top_dishes);
      expect(shown.length, query).toBeGreaterThan(0);
      for (const d of shown) expect(d.name, query).toMatch(dish);
    }
    const hyd = await user({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    for (const query of ["biriyani", "briyani"]) expect((await hyd("search_restaurants", { query, limit: 20 })).data.total_restaurants, query).toBe((await hyd("search_restaurants", { query: "biryani", limit: 20 })).data.total_restaurants);
  });
  it("says when nothing in the query was recognised, so general results aren't taken for matches", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const odd = (await call("search_restaurants", { query: "zorblax" })).data;
    expect(odd.results.length).toBeGreaterThan(0);
    expect(odd.note).toMatch(/Nothing on Twiggy is called "zorblax".*not matches/);
    for (const query of ["a light lunch", "something nice", "spicy", "masala dosa", "late night comfort food"]) expect((await call("search_restaurants", { query })).data.note, query).toBeUndefined();
    for (const query of ["keema", "lamb", "sandwiches"]) expect((await call("search_restaurants", { query })).data.when_nothing_matches.note, query).toContain("doesn't sell");
  });
  it("'sweets' works as a cuisine", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const { results } = (await call("search_restaurants", { cuisine: "sweets" })).data;
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(r.restaurant.cuisine).toBe("Desserts");
  });
  it("a misspelt cuisine works in any case", async () => {
    const call = await user({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    for (const cuisine of ["Biriyani", "biriyani", "BIRYANI"]) {
      const { results } = (await call("search_restaurants", { cuisine })).data;
      expect(results.length, cuisine).toBeGreaterThan(0);
      for (const r of results) expect(r.restaurant.cuisine).toBe("Biryani");
    }
  });
});

// Fifth review (24 Dec): every word had to be in ONE dish name, so naming two dishes found nothing.
describe("two dishes in one search", () => {
  const names = (r: any): string[] => [...new Set<string>(r.top_dishes.map((d: any) => d.name.replace(/ \(.*/, "")))];
  it.each([
    ["butter chicken and jeera rice", ["Butter Chicken", "Jeera Rice"]],
    ["butter chicken, jeera rice", ["Butter Chicken", "Jeera Rice"]],
    ["butter chicken jeera rice", ["Butter Chicken", "Jeera Rice"]],
    ["masala dosa + medu vada", ["Masala Dosa", "Medu Vada"]],
    ["gulab jamun and rasmalai", ["Gulab Jamun", "Rasmalai"]],
    ["pav bhaji or vada pav", ["Pav Bhaji", "Vada Pav"]],
  ])("'%s' puts places selling both first", async (query, both) => {
    const call = await looker({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const { results, note } = (await call("search_restaurants", { query })).data;
    expect(results.length).toBeGreaterThan(0);
    expect(names(results[0])).toEqual(expect.arrayContaining(both));
    expect(note).toMatch(/Read as separate requests:.*all of them, so one order can cover it/);
  });
  it("says when no one place sells both, and when one of them is unsafe or not sold", async () => {
    const any = await looker({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    expect((await any("search_restaurants", { query: "masala dosa and butter chicken" })).data.note).toContain("No single restaurant here sells all of them");
    const brownie = (await any("search_restaurants", { query: "brownie with ice cream" })).data;
    expect(brownie.note).toContain("doesn't sell ice cream");
    expect(names(brownie.results[0])).toContain("Chocolate Brownie");
    const veg = await looker({ diet: "veg", allergens: ["dairy"], city: "Bengaluru", budget: 500 });
    const half = (await veg("search_restaurants", { query: "butter chicken and jeera rice" })).data;
    expect(half.note).toMatch(/butter chicken is sold here but not safe for this user: .*dairy/);
    for (const r of half.results) for (const d of r.top_dishes) expect(d.name).toMatch(/^Jeera Rice/);
  });
  // Sixth review (24 Dec): "veg" in one dish hid the other, and the note said it wasn't there.
  it.each([
    ["nonveg", "Hyderabad", "veg biryani and chicken biryani", [/Veg Dum|Paneer/, /Chicken Biryani/]],
    ["nonveg", "Hyderabad", "veg and chicken biryani", [/Veg Dum|Paneer/, /Chicken Biryani/]],
    ["nonveg", "Hyderabad", "chicken or mutton biryani", [/Chicken Biryani/, /Mutton Biryani/]],
    ["nonveg", "Hyderabad", "paneer, chicken and egg biryani", [/Paneer Biryani/, /Chicken Biryani/, /Egg Biryani/]],
    ["nonveg", "Hyderabad", "chicken and veg biryani", [/Chicken Biryani/, /Veg Dum|Paneer/]],
    ["nonveg", "Hyderabad", "veg and non veg biryani", [/Veg Dum|Paneer/, /Chicken|Mutton/]],
    ["nonveg", "Hyderabad", "chicken biryani and something veg", [/Chicken Biryani/, /Veg|Paneer/]],
    ["nonveg", "Bengaluru", "veg hakka noodles and kung pao chicken", [/Hakka Noodles/, /Kung Pao/]],
    ["nonveg", "Bengaluru", "veg hakka noodles kung pao chicken", [/Hakka Noodles/, /Kung Pao/]],
    ["nonveg", "Mumbai", "fish fry and veg thali", [/Fish Fry/, /Veg Thali/]],
    ["eggetarian", "Bengaluru", "veg manchurian and egg fried rice", [/Veg Manchurian/, /Egg Fried Rice/]],
  ] as [string, string, string, RegExp[]][])("%s in %s: '%s' finds both", async (diet, city, query, both) => {
    const call = await looker({ diet, allergens: [], city, budget: 500 });
    const { results, note } = (await call("search_restaurants", { query })).data;
    expect(results.length).toBeGreaterThan(0);
    for (const dish of both) expect(names(results[0]).some((n) => dish.test(n)), `${dish} in ${names(results[0])}`).toBe(true);
    expect(note).toMatch(/all of them, so one order can cover it/);
    expect(note).not.toMatch(/matches|not safe|nothing meets/);
  });
  // Seventh review (24 Dec): "biryani" borrowed the "paneer" of the next dish, so every biryani
  // but Paneer Biryani was hidden and the note said none was safe.
  it.each([
    ["nonveg", ["tree_nut"], "Hyderabad", "biryani and chilli paneer", /Chicken|Mutton|Egg/],
    ["veg", [], "Mumbai", "biryani and butter chicken", /Veg Dum|Paneer/],
    ["eggetarian", ["soy"], "Chennai", "1 biryani, 1 butter chicken", /Biryani/],
    ["veg", [], "Hyderabad", "biryani and egg biryani", /Veg Dum|Paneer/],
    ["veg", [], "Hyderabad", "paneer and crab masala", /Paneer/],
  ] as [string, string[], string, string, RegExp][])("%s without %j in %s: '%s' still offers the safe one", async (diet, allergens, city, query, safe) => {
    const call = await looker({ diet, allergens, city, budget: 500 });
    const { results, note } = (await call("search_restaurants", { query })).data;
    expect(results.length).toBeGreaterThan(0);
    expect(names(results[0]).some((n) => safe.test(n)), names(results[0]).join(", ")).toBe(true);
    expect(note).not.toMatch(/biryani biryani|biryani egg biryani|biryani paneer|biryani chicken/);
  });
  // Eighth review (24 Dec): with nothing to offer, one dish's reason was given for both.
  it("gives each dish its own reason when none can be ordered", async () => {
    const jain = await looker({ diet: "jain", allergens: [], city: "Chennai", budget: 500 });
    const { results, when_nothing_matches } = (await jain("search_restaurants", { query: "masala dosa and jeera rice" })).data;
    expect(results).toHaveLength(0);
    expect(when_nothing_matches.note).toMatch(/masala dosa is sold here but not safe for this user: .*Jain/);
    expect(when_nothing_matches.note).toContain("jeera rice is sold only at places that are closed right now");
  });
  it("two whole names in a row are two dishes beside a third one as well", async () => {
    const call = await looker({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const { note } = (await call("search_restaurants", { query: "butter chicken jeera rice and gulab jamun" })).data;
    expect(note).toContain("Read as separate requests: butter chicken; jeera rice; gulab jamun.");
    expect(note).not.toMatch(/Nothing here matches/);
    // Two names that share a word.
    for (const query of ["butter chicken chettinad chicken", "chilli paneer kadai paneer"]) expect((await call("search_restaurants", { query })).data.results.length, query).toBeGreaterThan(0);
  });
  it("numbers between dishes separate them too", async () => {
    const call = await looker({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    for (const query of ["2 veg biryani 2 chicken biryani", "1 veg 1 non veg biryani", "one veg biryani one chicken biryani"]) {
      const { results, note } = (await call("search_restaurants", { query })).data;
      expect(note, query).toContain("all of them, so one order can cover it");
      expect(names(results[0]).some((n) => /Veg Dum|Paneer/.test(n)) && names(results[0]).some((n) => /Chicken|Mutton/.test(n)), query).toBe(true);
    }
  });
  it("'veg' on its own, or about the only dish, is still a filter for everything", async () => {
    const call = await looker({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 500 });
    for (const query of ["veg biryani", "biryani, veg", "veg, something spicy", "no non veg"]) {
      const { results } = (await call("search_restaurants", { query })).data;
      expect(results.length, query).toBeGreaterThan(0);
      for (const r of results) for (const d of r.top_dishes) expect(d.veg_type, `${query}: ${d.name}`).toBe("veg");
    }
  });
  it("says that a filter ruled a dish out, not that it isn't sold", async () => {
    const call = await looker({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    expect((await call("search_restaurants", { query: "butter chicken and jeera rice", veg_only: true })).data.note).toContain("butter chicken is sold here, but nothing meets the vegetarian filter");
  });
  it("one dish name is still one dish", async () => {
    const call = await looker({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    for (const query of ["masala dosa", "paneer butter masala", "chilli paneer"]) expect((await call("search_restaurants", { query })).data.note, query).toBeUndefined();
  });
  it("spring rolls aren't sold, and a chilly evening isn't a chilli dish", async () => {
    const call = await looker({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    expect((await call("search_restaurants", { query: "spring rolls" })).data.when_nothing_matches.note).toContain("doesn't sell spring rolls");
    const evening = (await call("search_restaurants", { query: "something for a chilly evening" })).data;
    expect(evening.results.some((r: any) => r.top_dishes.some((d: any) => !/chilli/i.test(d.name)))).toBe(true);
  });
});

describe("allergies to other foods, by the names menus use", () => {
  it.each([
    [["aloo"], "aloo paratha", /Aloo Paratha/], [["potato"], "aloo paratha", /Aloo Paratha/], [["potatoes"], "masala dosa", /Masala Dosa/],
    [["chillies"], "chilli paneer", /Chilli Paneer/], [["chili"], "chilli paneer", /Chilli Paneer/], [["mirchi"], "chilli paneer", /Chilli Paneer/],
    [["lentils"], "dal makhani", /Dal Makhani/], [["chole"], "chole bhature", /Chole/], [["rice"], "lemon rice", /Lemon Rice/], [["jeera"], "jeera rice", /Jeera Rice/], [["cumin"], "jeera rice", /Jeera Rice/], [["cocoa"], "brownie", /Brownie/], [["black gram"], "medu vada", /Medu Vada/], [["red gram"], "idli sambar", /Idli Sambar/], [["mirch"], "chilli paneer", /Chilli Paneer/], [["aaloo"], "aloo paratha", /Aloo Paratha/], [["meat"], "butter chicken", /Butter Chicken/],
  ])("%j: '%s' is refused", async (allergens, query, name) => {
    // Someone without the allergy finds the dish; the allergic user can neither find it nor add it by id.
    const free = await looker({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const dish = (await free("search_restaurants", { query })).data.results.flatMap((r: any) => r.top_dishes).find((d: any) => name.test(d.name));
    expect(dish).toBeTruthy();
    const call = await looker({ diet: "nonveg", allergens, city: "Bengaluru", budget: 500 });
    const found = (await call("search_restaurants", { query })).data;
    for (const r of found.results) for (const d of r.top_dishes) expect(d.name).not.toMatch(name);
    await refused(call("add_to_cart", { dish_id: dish.id }), /^ALLERGEN_CONFLICT/);
  });
});
