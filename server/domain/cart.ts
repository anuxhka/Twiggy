// The cart: one per user, one restaurant at a time.
//
// Every write path runs assertOrderable(), which enforces in code:
//  - the dish exists and its restaurant is open and delivers to the user's city
//  - the dish is safe for the user's diet and allergens (guardrails.ts)
import type { Db, Queryable } from "../db/client.js";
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
  // The profile or the restaurant may have changed since these were added. Checkout refuses them
  // either way; saying so here means the user finds out before they try to order.
  for (const l of lines) {
    const verdict = checkDish(user, l.d);
    if (!verdict.allowed) warnings.push(`${verdict.reasons.join("; ")}. Remove it to order.`);
  }
  if (r && !r.is_open) warnings.push(`${r.name} is closed right now, so this can't be ordered yet`);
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

/**
 * Locks this user's cart for the rest of the transaction. Every cart write and the
 * checkout take this lock first, so parallel tool calls (an MCP client may send a
 * JSON-RPC batch) run one after another instead of interleaving their read-check-write
 * steps. Without it, two adds could build one cart from two restaurants, or drop a
 * quantity.
 */
export async function lockCart(tx: Queryable, userId: string) {
  // One statement that creates the row or locks the one there. (Insert-if-missing then a
  // separate lock left a gap in which the row could be deleted, and the lock found nothing.)
  await tx.query("INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES ($1, NULL, now()) ON CONFLICT (user_id) DO UPDATE SET updated_at = now()", [userId]);
}

export async function addToCart(
  db: Db,
  user: UserProfile,
  input: { dish_id: string; quantity?: number; replace_cart?: boolean },
) {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_ITEM)
    throw new DomainError("QUANTITY_LIMIT", `Quantity must be between 1 and ${MAX_QUANTITY_PER_ITEM}`);

  const dish = await getDish(db, input.dish_id);
  assertOrderable(user, dish, dish.r);

  await db.tx(async (tx) => {
    await lockCart(tx, user.id);
    // The cart's restaurant is whatever its items come from (not a stored flag).
    const { rows } = await tx.query<{ restaurant_id: string }>(
      "SELECT DISTINCT d.restaurant_id FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id WHERE ci.user_id = $1",
      [user.id],
    );
    const current = rows.find((r) => r.restaurant_id !== dish.restaurant_id)?.restaurant_id;
    if (current && !input.replace_cart)
      throw new DomainError("CART_CONFLICT",
        `Your cart has items from another restaurant (${current}). Ask the user, then retry with replace_cart=true to start a new cart.`,
        { current_restaurant_id: current });
    // replace_cart starts a new cart, whichever restaurant the old items came from.
    if (input.replace_cart) await tx.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    await tx.query("UPDATE carts SET restaurant_id = $2, updated_at = now() WHERE user_id = $1", [user.id, dish.restaurant_id]);
    const existing = await tx.query<{ quantity: number }>("SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dish.id]);
    const newQty = (existing.rows[0]?.quantity ?? 0) + quantity;
    if (newQty > MAX_QUANTITY_PER_ITEM)
      throw new DomainError("QUANTITY_LIMIT", `At most ${MAX_QUANTITY_PER_ITEM} of one dish per order`);
    await tx.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, dish.id, newQty],
    );
  });
  return viewCart(db, user);
}

/** Sets an exact quantity ("make it two"); 0 removes the line ("swap the paneer..."). */
export async function updateCartItem(db: Db, user: UserProfile, input: { dish_id: string; quantity: number }) {
  const dishId = input.dish_id.trim().toUpperCase();
  if (input.quantity !== 0 && (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > MAX_QUANTITY_PER_ITEM))
    throw new DomainError("QUANTITY_LIMIT", `Quantity must be between 0 and ${MAX_QUANTITY_PER_ITEM}`);
  await db.tx(async (tx) => {
    await lockCart(tx, user.id);
    const { rows } = await tx.query("SELECT 1 FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dishId]);
    if (!rows[0]) throw new DomainError("NOT_FOUND", `${dishId} is not in your cart`);
    if (input.quantity === 0) {
      await tx.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dishId]);
    } else {
      // Re-check safety: the profile may have changed since the item was added.
      const dish = await getDish(tx, dishId);
      assertOrderable(user, dish, dish.r);
      await tx.query("UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2", [user.id, dishId, input.quantity]);
    }
  });
  return viewCart(db, user);
}

export async function clearCart(db: Db, user: UserProfile) {
  // Under the cart lock like every other cart write, so it can't land in the middle of a checkout.
  await db.tx(async (tx) => {
    await lockCart(tx, user.id);
    await tx.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
  });
  return viewCart(db, user);
}
