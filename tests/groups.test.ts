// Group orders: dishes from any restaurant in the host's city, per-member guardrails,
// host-only checkout into one order per restaurant, confirmation rules reused.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../server/db/client.js";
import { cancelGroupOrder, createGroup, groupMenu, groupRestaurants, placeGroupOrder, previewGroupOrder, setGroupItem, viewGroup } from "../server/domain/groups.js";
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
    const found = await groupRestaurants(db, friend, g.group_id, "dosa");
    expect(found.city).toBe("Bengaluru"); // the host's city, though the friend lives in Pune
    const menu = await groupMenu(db, friend, g.group_id, "R001");
    expect(menu.dishes.every((d) => d.allowed_for_you)).toBe(true);
    expect(await code(groupMenu(db, friend, g.group_id, "R002"))).toBe("OUT_OF_CITY");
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
