// The cart: one per user, one restaurant at a time.
//
// Every write path runs assertOrderable(), which enforces in code:
//  - the dish exists and its restaurant is open and delivers to the user's city
//  - the dish is safe for the user's diet and allergens (guardrails.ts)
import type { Queryable } from "../db/client.js";
import { getDish, type DishRow, type RestaurantRow } from "./catalog.js";
import { DomainError } from "./errors.js";
import { etaMinutes } from "./eta.js";
import { checkDish } from "./guardrails.js";
import type { UserProfile } from "./profile.js";

export const MAX_QUANTITY_PER_ITEM = 20;

export function assertOrderable(user: UserProfile, dish: DishRow, r: RestaurantRow) {
  if (r.city !== user.city)
    throw new DomainError("OUT_OF_CITY", `${r.name} is in ${r.city}; your delivery address is in ${user.city}`);
  if (!r.is_open)
    throw new DomainError("RESTAURANT_CLOSED", `${r.name} is closed right now and cannot take orders`);
  const verdict = checkDish(user, dish);
  if (!verdict.allowed) {
    const code = verdict.codes.some((c) => c.startsWith("ALLERGEN")) ? "ALLERGEN_CONFLICT" : "DIET_CONFLICT";
    throw new DomainError(code, `Blocked: ${verdict.reasons.join("; ")}`, { dish_id: dish.id, reasons: verdict.codes });
  }
}

interface CartLineRow {
  dish_id: string;
  quantity: number;
  d: DishRow;
  r: RestaurantRow;
}

async function cartLines(db: Queryable, userId: string): Promise<CartLineRow[]> {
  const { rows } = await db.query<CartLineRow>(
    `SELECT ci.dish_id, ci.quantity, row_to_json(d.*) AS d, row_to_json(r.*) AS r
     FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id JOIN restaurants r ON r.id = d.restaurant_id
     WHERE ci.user_id = $1 ORDER BY ci.dish_id`,
    [userId],
  );
  return rows;
}

export async function viewCart(db: Queryable, user: UserProfile) {
  const lines = await cartLines(db, user.id);
  const r = lines[0]?.r;
  const items = lines.map((l) => ({
    dish_id: l.dish_id,
    name: l.d.name,
    unit_price: l.d.price,
    quantity: l.quantity,
    line_total: l.d.price * l.quantity,
    veg_type: l.d.veg_type,
    spice_level: l.d.spice_level,
    allergens: l.d.allergens,
  }));
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const prep = Math.max(0, ...lines.map((l) => l.d.prep_minutes));
  const warnings: string[] = [];
  if (total > user.budget) warnings.push(`Total ₹${total} is above your usual budget of ₹${user.budget}`);
  return {
    restaurant: r ? { id: r.id, name: r.name, is_open: r.is_open } : null,
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    total,
    currency: "INR",
    eta_minutes: r ? etaMinutes(prep, r, user.address) : null,
    budget: user.budget,
    warnings,
  };
}
export type CartView = Awaited<ReturnType<typeof viewCart>>;

export async function addToCart(
  db: Queryable,
  user: UserProfile,
  input: { dish_id: string; quantity?: number; replace_cart?: boolean },
) {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_ITEM)
    throw new DomainError("QUANTITY_LIMIT", `Quantity must be between 1 and ${MAX_QUANTITY_PER_ITEM}`);

  const dish = await getDish(db, input.dish_id);
  assertOrderable(user, dish, dish.r);

  const { rows } = await db.query<{ restaurant_id: string | null }>(
    "SELECT c.restaurant_id FROM carts c WHERE c.user_id = $1 AND EXISTS (SELECT 1 FROM cart_items ci WHERE ci.user_id = c.user_id)",
    [user.id],
  );
  const current = rows[0]?.restaurant_id;
  if (current && current !== dish.restaurant_id) {
    if (!input.replace_cart)
      throw new DomainError("CART_CONFLICT",
        `Your cart has items from another restaurant (${current}). Ask the user, then retry with replace_cart=true to start a new cart.`,
        { current_restaurant_id: current });
    await db.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
  }

  await db.query(
    `INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id, updated_at = now()`,
    [user.id, dish.restaurant_id],
  );
  const existing = await db.query<{ quantity: number }>("SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dish.id]);
  const newQty = (existing.rows[0]?.quantity ?? 0) + quantity;
  if (newQty > MAX_QUANTITY_PER_ITEM)
    throw new DomainError("QUANTITY_LIMIT", `At most ${MAX_QUANTITY_PER_ITEM} of one dish per order`);
  await db.query(
    `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
    [user.id, dish.id, newQty],
  );
  return viewCart(db, user);
}

/** Sets an exact quantity ("make it two"); 0 removes the line ("swap the paneer..."). */
export async function updateCartItem(db: Queryable, user: UserProfile, input: { dish_id: string; quantity: number }) {
  const dishId = input.dish_id.trim().toUpperCase();
  const { rows } = await db.query("SELECT 1 FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dishId]);
  if (!rows[0]) throw new DomainError("NOT_FOUND", `${dishId} is not in your cart`);
  if (input.quantity === 0) {
    await db.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dishId]);
  } else {
    if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > MAX_QUANTITY_PER_ITEM)
      throw new DomainError("QUANTITY_LIMIT", `Quantity must be between 0 and ${MAX_QUANTITY_PER_ITEM}`);
    // Re-check safety: the profile may have changed since the item was added.
    const dish = await getDish(db, dishId);
    assertOrderable(user, dish, dish.r);
    await db.query("UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2", [user.id, dishId, input.quantity]);
  }
  return viewCart(db, user);
}

export async function clearCart(db: Queryable, user: UserProfile) {
  await db.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
  return viewCart(db, user);
}
