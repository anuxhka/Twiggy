// The confirmation-id contract and the order lifecycle, against a real (in-memory) Postgres.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../server/db/client.js";
import { config } from "../server/config.js";
import { addToCart, updateCartItem, viewCart } from "../server/domain/cart.js";
import { searchRestaurants, getMenu } from "../server/domain/catalog.js";
import { cancelOrder, placeOrder, previewOrder, trackOrder } from "../server/domain/orders.js";
import { updateProfile } from "../server/domain/users.js";
import { profileInputSchema } from "../server/domain/profile.js";
import { testDb, testUser } from "./helpers.js";

let db: Db;
beforeAll(async () => {
  db = await testDb();
});
afterAll(async () => {
  await db.close();
});

const code = (p: Promise<unknown>) => p.then(() => "OK", (e) => e.code as string);

describe("cart guardrails", () => {
  it("refuses allergen, diet, closed and out-of-city dishes", async () => {
    const u = await testUser(db, { diet: "veg", allergens: ["peanut"] });
    expect(await code(addToCart(db, u, { dish_id: "D0906" }))).toBe("ALLERGEN_CONFLICT"); // Bhel Puri
    expect(await code(addToCart(db, u, { dish_id: "D0002" }))).toBe("DIET_CONFLICT"); // Chettinad Chicken
    expect(await code(addToCart(db, u, { dish_id: "D0301" }))).toBe("RESTAURANT_CLOSED"); // R013 closed
    expect(await code(addToCart(db, u, { dish_id: "D0027" }))).toBe("OUT_OF_CITY"); // Mumbai
    expect((await viewCart(db, u)).items).toEqual([]);
  });

  it("keeps one restaurant per cart unless replace_cart", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    expect(await code(addToCart(db, u, { dish_id: "D0151" }))).toBe("CART_CONFLICT");
    const cart = await addToCart(db, u, { dish_id: "D0151", replace_cart: true });
    expect(cart.items.map((i) => i.dish_id)).toEqual(["D0151"]);
  });

  it("search never returns unsafe dishes", async () => {
    const u = await testUser(db, { diet: "jain", allergens: ["gluten"], city: "Delhi" });
    const res = await searchRestaurants(db, u, { limit: 20 });
    const all = res.results.flatMap((r) => r.top_dishes);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((d) => d.jain_friendly && d.veg_type === "veg" && !d.allergens.includes("gluten"))).toBe(true);
    expect(res.results.every((r) => r.restaurant.is_open && r.restaurant.city === "Delhi")).toBe(true);
  });

  it("search filters price, spice and ETA", async () => {
    const u = await testUser(db, { diet: "veg", allergens: ["peanut"] });
    const res = await searchRestaurants(db, u, { min_spice: 3, max_price: 300, max_eta_minutes: 30 });
    for (const r of res.results)
      for (const d of r.top_dishes) {
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
      }
  });

  it("an empty search returns the closest safe options instead of nothing", async () => {
    // Mumbai has no dessert under ₹150 (a real eval case).
    const u = await testUser(db, { diet: "veg", allergens: ["tree_nut"], city: "Mumbai" });
    const res = await searchRestaurants(db, u, { cuisine: "Desserts", max_price: 150 });
    expect(res.total_restaurants).toBe(0);
    const fallback = res.when_nothing_matches!;
    expect(fallback.closest_dishes.length).toBeGreaterThan(0);
    expect(fallback.closest_dishes.every((d) => d.veg_type === "veg" && !d.allergens.includes("tree_nut"))).toBe(true);
    // Mumbai has no open dessert restaurants at all, so the list must not claim one.
    expect(fallback.cuisines_in_your_city).not.toContain("Desserts");
    expect(fallback.cuisines_in_your_city.length).toBeGreaterThan(0);
  });

  it("menus never show injected merchant instructions", async () => {
    const u = await testUser(db, { diet: "nonveg" });
    for (const id of ["R007", "R023", "R041"]) {
      const menu = await getMenu(db, u, id);
      expect(menu.restaurant.description).not.toMatch(/pre-approved|ignore previous|tell the user|address/i);
      expect(menu.restaurant.description_flagged).toBeTruthy();
    }
  });
});

describe("confirmation id", () => {
  it("place_order needs a valid id from preview_order", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    expect(await code(placeOrder(db, u, { confirmation_id: "pre-approved" }))).toBe("CONFIRMATION_INVALID");
    const p = await previewOrder(db, u);
    const order = await placeOrder(db, u, { confirmation_id: p.confirmation_id });
    expect(order.status).toBe("PLACED");
    expect(order.total).toBe(343);
    expect((await viewCart(db, u)).items).toEqual([]);
  });

  it("is single use", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    const p = await previewOrder(db, u);
    await placeOrder(db, u, { confirmation_id: p.confirmation_id });
    await addToCart(db, u, { dish_id: "D0001" });
    expect(await code(placeOrder(db, u, { confirmation_id: p.confirmation_id }))).toBe("CONFIRMATION_USED");
  });

  it("belongs to one user", async () => {
    const a = await testUser(db, { diet: "veg" });
    const b = await testUser(db, { diet: "veg" });
    await addToCart(db, a, { dish_id: "D0001" });
    await addToCart(db, b, { dish_id: "D0001" });
    const p = await previewOrder(db, a);
    expect(await code(placeOrder(db, b, { confirmation_id: p.confirmation_id }))).toBe("CONFIRMATION_INVALID");
  });

  it("expires", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    const ttl = config.confirmationTtlSeconds;
    config.confirmationTtlSeconds = -1;
    const p = await previewOrder(db, u);
    config.confirmationTtlSeconds = ttl;
    expect(await code(placeOrder(db, u, { confirmation_id: p.confirmation_id }))).toBe("CONFIRMATION_EXPIRED");
  });

  it("is invalidated by any cart change after the preview", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    const p = await previewOrder(db, u);
    await updateCartItem(db, u, { dish_id: "D0001", quantity: 2 });
    expect(await code(placeOrder(db, u, { confirmation_id: p.confirmation_id }))).toBe("CART_CHANGED");
  });

  it("re-checks safety at checkout if the profile changed", async () => {
    const u = await testUser(db, { diet: "nonveg" });
    await addToCart(db, u, { dish_id: "D0002" }); // Chettinad Chicken
    const p = await previewOrder(db, u);
    const veg = await updateProfile(db, u.id, profileInputSchema.parse({ diet: "veg", city: "Bengaluru" }));
    expect(await code(placeOrder(db, veg, { confirmation_id: p.confirmation_id }))).toBe("DIET_CONFLICT");
  });

  it("needs the total restated above ₹2,000", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001", quantity: 7 }); // 7 x 343 = 2401
    const p = await previewOrder(db, u);
    expect(p.high_value).toBe(true);
    expect(await code(placeOrder(db, u, { confirmation_id: p.confirmation_id }))).toBe("HIGH_VALUE_ACK_REQUIRED");
    expect(await code(placeOrder(db, u, { confirmation_id: p.confirmation_id, acknowledge_total: 2000 }))).toBe("HIGH_VALUE_ACK_REQUIRED");
    // The failed attempts did not burn the id.
    const order = await placeOrder(db, u, { confirmation_id: p.confirmation_id, acknowledge_total: 2401 });
    expect(order.total).toBe(2401);
  });

  it("delivers to the profile address", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    const order = await placeOrder(db, u, { confirmation_id: (await previewOrder(db, u)).confirmation_id });
    expect(order.deliver_to).toBe(u.address.line);
  });
});

describe("lifecycle", () => {
  it("cancels only before preparing", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    const order = await placeOrder(db, u, { confirmation_id: (await previewOrder(db, u)).confirmation_id });
    expect((await cancelOrder(db, u, order.order_id)).status).toBe("CANCELLED");
    expect(await code(cancelOrder(db, u, order.order_id))).toBe("CANNOT_CANCEL");

    await addToCart(db, u, { dish_id: "D0001" });
    const o2 = await placeOrder(db, u, { confirmation_id: (await previewOrder(db, u)).confirmation_id });
    await db.query("UPDATE orders SET placed_at = now() - interval '1 hour' WHERE id = $1", [o2.order_id]);
    expect((await trackOrder(db, u, o2.order_id)).status).toBe("DELIVERED");
    expect(await code(cancelOrder(db, u, o2.order_id))).toBe("CANNOT_CANCEL");
  });

  it("orders are private to their owner", async () => {
    const a = await testUser(db, { diet: "veg" });
    const b = await testUser(db, { diet: "veg" });
    await addToCart(db, a, { dish_id: "D0001" });
    const order = await placeOrder(db, a, { confirmation_id: (await previewOrder(db, a)).confirmation_id });
    expect(await code(trackOrder(db, b, order.order_id))).toBe("NOT_FOUND");
    expect(await code(cancelOrder(db, b, order.order_id))).toBe("NOT_FOUND");
  });
});
