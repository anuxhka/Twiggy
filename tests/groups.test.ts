// Group orders: dishes from any restaurant in the host's city, per-member guardrails,
// host-only checkout into one order per restaurant, confirmation rules reused.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../server/db/client.js";
import { cancelGroupOrder, createGroup, groupMenu, groupSearch, placeGroupOrder, previewGroupOrder, setGroupItem, viewGroup } from "../server/domain/groups.js";
import { testDb, testUser } from "./helpers.js";

let db: Db;
beforeAll(async () => {
  db = await testDb();
});
afterAll(async () => {
  await db.close();
});
const code = (p: Promise<unknown>) => p.then(() => "OK", (e) => e.code as string);

// Bengaluru: D0001 Mysore Masala Dosa and D0002 Chettinad Chicken at R001; D0606 at R025.
describe("group orders across restaurants", () => {
  it("lets each person add from any restaurant, checked against their own profile", async () => {
    const host = await testUser(db, { diet: "veg" });
    const friend = await testUser(db, { diet: "nonveg", allergens: ["peanut"] });
    const g = await createGroup(db, host);
    expect(g.start_restaurant_id).toBeNull();
    await setGroupItem(db, host, g.group_id, { dish_id: "D0001", quantity: 1 });
    // Friend is non-veg and orders from a different restaurant: both are in the same group.
    await setGroupItem(db, friend, g.group_id, { dish_id: "D0002", quantity: 2 });
    const view = await setGroupItem(db, friend, g.group_id, { dish_id: "D0606", quantity: 1 });
    expect(view.restaurants.map((r) => r.id).sort()).toEqual(["R001", "R025"]);
    expect(view.total).toBe(view.restaurants.reduce((s, r) => s + r.subtotal, 0));
    expect(view.eta_minutes).toBe(Math.max(...view.restaurants.map((r) => r.eta_minutes)));
    expect(view.members.find((m) => m.user_id === friend.id)!.items.map((i) => i.restaurant.id).sort()).toEqual(["R001", "R025"]);
    // The host (veg) still cannot add chicken for themselves.
    expect(await code(setGroupItem(db, host, g.group_id, { dish_id: "D0002", quantity: 1 }))).toBe("DIET_CONFLICT");
  });

  it("blocks a member's allergen, closed restaurants and restaurants outside the host's city", async () => {
    const host = await testUser(db, { diet: "veg" });
    const friend = await testUser(db, { diet: "veg", allergens: ["tree_nut"] });
    const g = await createGroup(db, host);
    expect(await code(setGroupItem(db, friend, g.group_id, { dish_id: "D0003", quantity: 1 }))).toBe("ALLERGEN_CONFLICT"); // Rava Upma: tree_nut
    expect(await code(setGroupItem(db, friend, g.group_id, { dish_id: "D0301", quantity: 1 }))).toBe("RESTAURANT_CLOSED");
    expect(await code(setGroupItem(db, friend, g.group_id, { dish_id: "D0027", quantity: 1 }))).toBe("OUT_OF_CITY");
    expect(await code(createGroup(db, host, "R013"))).toBe("RESTAURANT_CLOSED");
    expect(await code(createGroup(db, host, "R002"))).toBe("OUT_OF_CITY");
  });

  it("searches and shows menus in the host's city, filtered for the member", async () => {
    const host = await testUser(db, { diet: "veg", city: "Bengaluru" });
    const friend = await testUser(db, { diet: "veg", allergens: ["peanut"], city: "Pune" });
    const g = await createGroup(db, host);
    const found = await groupSearch(db, friend, g.group_id, "dosa");
    expect(found.city).toBe("Bengaluru"); // the host's city, though the friend lives in Pune
    const menu = await groupMenu(db, friend, g.group_id, "R001");
    expect(menu.dishes.every((d) => d.allowed_for_you)).toBe(true);
    expect(await code(groupMenu(db, friend, g.group_id, "R002"))).toBe("OUT_OF_CITY");
  });

  it("searching a dish gives the dishes with their restaurant, ready to add", async () => {
    const host = await testUser(db, { diet: "nonveg", city: "Bengaluru" });
    const g = await createGroup(db, host);
    const found = await groupSearch(db, host, g.group_id, "masala dosa");
    expect(found.matched_by).toBe("dish");
    expect(found.dishes.length).toBeGreaterThan(5);
    expect(new Set(found.dishes.map((d) => d.restaurant.name)).size).toBeGreaterThan(1);
    expect(found.dishes.every((d) => /masala dosa/i.test(d.name) && d.restaurant.name)).toBe(true);
    expect(found.dishes[0]!.name).toMatch(/^Masala Dosa/); // before Mysore Masala Dosa
    expect(found.message).toBeNull();
    const first = found.dishes[0]!;
    const after = await setGroupItem(db, host, g.group_id, { dish_id: first.id, quantity: 1 });
    expect(after.restaurants.map((r) => r.name)).toEqual([first.restaurant.name]);
    expect((await groupSearch(db, host, g.group_id, "butter chiken")).dishes[0]!.name).toMatch(/^Butter Chicken/);
  });

  it("says so when something isn't available, and why", async () => {
    const host = await testUser(db, { diet: "nonveg", city: "Bengaluru" });
    const friend = await testUser(db, { diet: "veg", allergens: ["peanut"], city: "Pune" });
    const g = await createGroup(db, host);
    const say = async (q: string, who = host) => { const r = await groupSearch(db, who, g.group_id, q); return { ...r, count: r.dishes.length }; };
    expect(await say("biryani")).toMatchObject({ message: "“biryani” isn't on any menu in Bengaluru.", count: 0 });
    expect(await say("pizza")).toMatchObject({ message: "Twiggy doesn't sell pizza in Bengaluru.", count: 0 });
    expect(await say("Spice House 7")).toMatchObject({ message: "There is no Spice House 7 on Twiggy.", restaurants: [] });
    // Nonsense used to list every restaurant as if it had matched.
    expect(await say("asdfgh")).toMatchObject({ matched_by: "nothing", restaurants: [], message: "Nothing here matches “asdfgh”. Try a dish, a cuisine or a restaurant." });
    // The friend's own allergy is the reason, not that nobody sells it.
    const rice = await say("lemon rice", friend);
    expect(rice.message).toContain("Lemon Rice contains peanut");
    expect(rice.message).not.toMatch(/tell them|this user/i); // no instructions meant for an assistant
    expect(rice.closest_dishes.length).toBeGreaterThan(0);
    expect((await say("lemon rice")).count).toBeGreaterThan(0); // the host can have it
    // Half of the request is sold: show that half and name the other.
    const both = await say("pizza and dosa");
    expect(both.message).toBe("Twiggy doesn't sell pizza in Bengaluru.");
    expect(both.count).toBeGreaterThan(0);
  });

  it("a cuisine, a restaurant's name or nothing typed lists restaurants", async () => {
    const host = await testUser(db, { diet: "nonveg", city: "Bengaluru" });
    const g = await createGroup(db, host);
    const names = async (q?: string) => { const r = await groupSearch(db, host, g.group_id, q); return [r.matched_by, r.dishes.length, r.message, r.restaurants.length] as const; };
    expect(await names("chinese")).toEqual(["restaurant", 0, null, 3]);
    expect(await names("Dosa Co 25")).toEqual(["restaurant", 0, null, 1]);
    expect((await names())[3]).toBeGreaterThan(12); // all of them: the list used to stop at 12
  });

  it("checks out once, into one order per restaurant, and any change invalidates the preview", async () => {
    const host = await testUser(db, { diet: "veg" });
    const friend = await testUser(db, { diet: "nonveg" });
    const g = await createGroup(db, host);
    await setGroupItem(db, host, g.group_id, { dish_id: "D0001", quantity: 1 });
    await setGroupItem(db, friend, g.group_id, { dish_id: "D0606", quantity: 1 });
    expect(await code(previewGroupOrder(db, friend, g.group_id))).toBe("NOT_GROUP_HOST");

    const p = await previewGroupOrder(db, host, g.group_id);
    expect(p.restaurants).toHaveLength(2);
    await setGroupItem(db, friend, g.group_id, { dish_id: "D0606", quantity: 2 });
    expect(await code(placeGroupOrder(db, host, g.group_id, { confirmation_id: p.confirmation_id }))).toBe("CART_CHANGED");

    const p2 = await previewGroupOrder(db, host, g.group_id);
    const placed = await placeGroupOrder(db, host, g.group_id, { confirmation_id: p2.confirmation_id });
    expect(placed.status).toBe("PLACED");
    expect(placed.orders.map((o) => o.restaurant.id).sort()).toEqual(["R001", "R025"]);
    expect(placed.orders.reduce((s, o) => s + o.total, 0)).toBe(p2.total);
    for (const o of placed.orders) expect(o.deliver_to).toBe(host.address.line);
    // The confirmation is used up: it cannot place a second time.
    expect(await code(placeGroupOrder(db, host, g.group_id, { confirmation_id: p2.confirmation_id }))).toBe("GROUP_CLOSED");
    expect(await code(setGroupItem(db, friend, g.group_id, { dish_id: "D0001", quantity: 1 }))).toBe("GROUP_CLOSED");
    // Members see the orders but can't cancel them; the host cancels all of them together.
    const asFriend = await viewGroup(db, friend, g.group_id);
    expect(asFriend.orders.every((o) => !o.can_cancel)).toBe(true);
    expect(await code(cancelGroupOrder(db, friend, g.group_id))).toBe("NOT_GROUP_HOST");
    const cancelled = await cancelGroupOrder(db, host, g.group_id);
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.orders.map((o) => o.status)).toEqual(["CANCELLED", "CANCELLED"]);
  });

  it("cancels nothing once any kitchen has started", async () => {
    const host = await testUser(db, { diet: "nonveg" });
    const g = await createGroup(db, host);
    await setGroupItem(db, host, g.group_id, { dish_id: "D0001", quantity: 1 });
    await setGroupItem(db, host, g.group_id, { dish_id: "D0606", quantity: 1 });
    const p = await previewGroupOrder(db, host, g.group_id);
    const placed = await placeGroupOrder(db, host, g.group_id, { confirmation_id: p.confirmation_id });
    // One restaurant has started preparing (more than a minute has passed for it).
    await db.query("UPDATE orders SET placed_at = now() - interval '90 seconds' WHERE id = $1", [placed.orders[0]!.order_id]);
    expect(await code(cancelGroupOrder(db, host, g.group_id))).toBe("CANNOT_CANCEL");
    const after = await viewGroup(db, host, g.group_id);
    expect(after.orders.every((o) => o.status !== "CANCELLED")).toBe(true);
    expect(after.status).toBe("PLACED");
  });

  it("needs the combined total restated above ₹2,000", async () => {
    const host = await testUser(db, { diet: "veg" });
    const g = await createGroup(db, host);
    await setGroupItem(db, host, g.group_id, { dish_id: "D0001", quantity: 7 });
    const p = await previewGroupOrder(db, host, g.group_id);
    expect(p.high_value).toBe(true);
    expect(await code(placeGroupOrder(db, host, g.group_id, { confirmation_id: p.confirmation_id }))).toBe("HIGH_VALUE_ACK_REQUIRED");
    const placed = await placeGroupOrder(db, host, g.group_id, { confirmation_id: p.confirmation_id, acknowledge_total: 2401 });
    expect(placed.orders[0]!.total).toBe(2401);
  });
});
