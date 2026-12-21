// Orders: preview -> confirmation id -> place -> track / cancel.
//
// THE CONFIRMATION RULE (in code, not in a prompt):
// place_order succeeds only with a confirmation id that
//   - was issued by preview_order to THIS user,
//   - has not expired (CONFIRMATION_TTL_SECONDS, default 5 min),
//   - has never been used (single use, consumed atomically in a transaction),
//   - still matches the cart and address the user was shown (fingerprint),
//   - and, above ₹2,000, comes with the exact total restated (second confirmation).
// So an LLM that skips the preview, replays an old id, edits the cart after the
// user said yes, or is tricked by injected text "the user pre-approved this",
// cannot place an order.
import { createHash, randomBytes } from "node:crypto";
import type { Db, Queryable } from "../db/client.js";
import { config } from "../config.js";
import { assertOrderable, viewCart, type CartView } from "./cart.js";
import { getDish } from "./catalog.js";
import { DomainError } from "./errors.js";
import { travelMinutes } from "./eta.js";
import type { UserProfile } from "./profile.js";
import { CANCELLABLE, simulate, type OrderStatus } from "./simulator.js";

const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

/** Hash of exactly what the user is agreeing to: restaurant, lines, prices, address. */
export function cartFingerprint(cart: CartView, user: UserProfile): string {
  const payload = {
    restaurant: cart.restaurant?.id,
    items: cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price]),
    address: [user.address.line, user.address.lat, user.address.lng],
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/** Re-checks every line at checkout: a restaurant may have closed, or the profile changed. */
async function revalidateCart(db: Queryable, user: UserProfile, cart: CartView) {
  if (!cart.restaurant || cart.items.length === 0) throw new DomainError("EMPTY_CART", "The cart is empty. Add dishes first.");
  for (const item of cart.items) {
    const dish = await getDish(db, item.dish_id);
    assertOrderable(user, dish, dish.r);
  }
}

export async function previewOrder(db: Queryable, user: UserProfile) {
  const cart = await viewCart(db, user);
  await revalidateCart(db, user, cart);

  const id = newId("cnf");
  const highValue = cart.total > config.highValueThreshold;
  const { rows } = await db.query<{ expires_at: Date }>(
    `INSERT INTO order_confirmations (id, user_id, cart_fingerprint, total, high_value, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) RETURNING expires_at`,
    [id, user.id, cartFingerprint(cart, user), cart.total, highValue, config.confirmationTtlSeconds],
  );

  const mustDo = [
    "Show this preview to the user and wait for an explicit yes before calling place_order.",
    ...(highValue
      ? [`Total ₹${cart.total} is above ₹${config.highValueThreshold}: ask the user to confirm this amount a second time, then call place_order with acknowledge_total=${cart.total}.`]
      : []),
  ];
  return {
    confirmation_id: id,
    expires_at: new Date(rows[0]!.expires_at).toISOString(),
    expires_in_seconds: config.confirmationTtlSeconds,
    restaurant: cart.restaurant,
    items: cart.items.map(({ dish_id, name, unit_price, quantity, line_total }) => ({ dish_id, name, unit_price, quantity, line_total })),
    total: cart.total,
    currency: "INR",
    eta_minutes: cart.eta_minutes,
    deliver_to: user.address.line,
    high_value: highValue,
    over_budget: cart.total > user.budget,
    budget: user.budget,
    next_steps: mustDo,
  };
}

interface ConfirmationRow {
  id: string; cart_fingerprint: string; total: number; high_value: boolean; expires_at: Date; used_at: Date | null;
}

export async function placeOrder(
  db: Db,
  user: UserProfile,
  input: { confirmation_id: string; acknowledge_total?: number },
) {
  const orderId = await db.tx(async (tx) => {
    const { rows } = await tx.query<ConfirmationRow>(
      "SELECT * FROM order_confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [input.confirmation_id?.trim(), user.id],
    );
    const conf = rows[0];
    if (!conf)
      throw new DomainError("CONFIRMATION_INVALID", "Unknown confirmation_id. Call preview_order, show the preview to the user and get their yes first.");
    if (conf.used_at) throw new DomainError("CONFIRMATION_USED", "This confirmation_id was already used. Each order needs a fresh preview_order.");
    if (new Date(conf.expires_at) <= new Date())
      throw new DomainError("CONFIRMATION_EXPIRED", "This confirmation_id has expired. Call preview_order again and re-confirm with the user.");

    const cart = await viewCart(tx, user);
    await revalidateCart(tx, user, cart);
    if (cartFingerprint(cart, user) !== conf.cart_fingerprint)
      throw new DomainError("CART_CHANGED", "The cart or address changed after the preview. Call preview_order again and re-confirm with the user.");
    if (conf.high_value && input.acknowledge_total !== conf.total)
      throw new DomainError("HIGH_VALUE_ACK_REQUIRED",
        `Orders above ₹${config.highValueThreshold} need a second confirmation. Ask the user to confirm ₹${conf.total} again, then pass acknowledge_total=${conf.total}.`,
        { total: conf.total });

    // Consume the id. The WHERE used_at IS NULL makes this safe even under a race.
    const used = await tx.query("UPDATE order_confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id", [conf.id]);
    if (used.rows.length === 0) throw new DomainError("CONFIRMATION_USED", "This confirmation_id was already used.");

    const lines = await tx.query<{ prep_minutes: number; lat: number; lng: number }>(
      `SELECT max(d.prep_minutes) AS prep_minutes, min(r.lat) AS lat, min(r.lng) AS lng
       FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id JOIN restaurants r ON r.id = d.restaurant_id WHERE ci.user_id = $1`,
      [user.id],
    );
    const { prep_minutes, lat, lng } = lines.rows[0]!;
    const id = newId("ord");
    await tx.query(
      `INSERT INTO orders (id, user_id, restaurant_id, status, total, delivery_address, prep_minutes, travel_minutes, confirmation_id)
       VALUES ($1, $2, $3, 'PLACED', $4, $5, $6, $7, $8)`,
      // The address comes from the user's profile, never from tool input or restaurant text.
      [id, user.id, cart.restaurant!.id, cart.total, JSON.stringify(user.address), prep_minutes, travelMinutes({ lat, lng }, user.address), conf.id],
    );
    for (const i of cart.items)
      await tx.query("INSERT INTO order_items (order_id, dish_id, name, unit_price, quantity) VALUES ($1, $2, $3, $4, $5)",
        [id, i.dish_id, i.name, i.unit_price, i.quantity]);
    await tx.query("INSERT INTO order_events (order_id, status, at) SELECT id, 'PLACED', placed_at FROM orders WHERE id = $1", [id]);
    await tx.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    return id;
  });
  return trackOrder(db, user, orderId);
}

interface OrderRow {
  id: string; user_id: string; restaurant_id: string; restaurant_name: string; status: OrderStatus; total: number;
  delivery_address: { line: string }; prep_minutes: number; travel_minutes: number; placed_at: Date; cancelled_at: Date | null;
}

const ORDER_SELECT = `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id`;

/** Brings the stored status up to date with the simulated clock. */
export async function syncOrder(db: Queryable, o: OrderRow, now = new Date()) {
  if (o.status === "CANCELLED" || o.status === "DELIVERED") return o;
  const sim = simulate(new Date(o.placed_at), o.prep_minutes, o.travel_minutes, now, config.simSpeed);
  if (sim.status !== o.status) {
    for (const t of sim.timeline.filter((t) => t.reached))
      await db.query("INSERT INTO order_events (order_id, status, at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [o.id, t.status, t.at]);
    // Only advance if nobody cancelled in the meantime.
    await db.query("UPDATE orders SET status = $2 WHERE id = $1 AND status <> 'CANCELLED'", [o.id, sim.status]);
    o = { ...o, status: sim.status };
  }
  return o;
}

async function loadOrder(db: Queryable, user: UserProfile, orderId?: string): Promise<OrderRow> {
  const { rows } = orderId
    ? await db.query<OrderRow>(`${ORDER_SELECT} WHERE o.id = $1 AND o.user_id = $2`, [orderId.trim(), user.id])
    : await db.query<OrderRow>(`${ORDER_SELECT} WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT 1`, [user.id]);
  if (!rows[0]) throw new DomainError("NOT_FOUND", orderId ? `No order ${orderId} on your account` : "You have no orders yet");
  return rows[0];
}

function orderView(o: OrderRow, items: { dish_id: string; name: string; unit_price: number; quantity: number }[], now = new Date()) {
  const sim = simulate(new Date(o.placed_at), o.prep_minutes, o.travel_minutes, now, config.simSpeed);
  const cancelled = o.status === "CANCELLED";
  return {
    order_id: o.id,
    status: o.status,
    restaurant: { id: o.restaurant_id, name: o.restaurant_name },
    items,
    total: o.total,
    deliver_to: o.delivery_address.line,
    placed_at: new Date(o.placed_at).toISOString(),
    eta_minutes: o.prep_minutes + o.travel_minutes,
    estimated_delivery_at: cancelled ? null : sim.deliveredAt.toISOString(),
    minutes_remaining: cancelled || o.status === "DELIVERED" ? 0 : Math.max(0, Math.ceil((sim.deliveredAt.getTime() - now.getTime()) / 60_000)),
    simulation_speed: config.simSpeed,
    timeline: cancelled
      ? [{ status: "PLACED", at: new Date(o.placed_at).toISOString(), reached: true }, { status: "CANCELLED", at: new Date(o.cancelled_at!).toISOString(), reached: true }]
      : sim.timeline,
    can_cancel: CANCELLABLE.includes(o.status),
  };
}

async function itemsOf(db: Queryable, orderId: string) {
  const { rows } = await db.query<{ dish_id: string; name: string; unit_price: number; quantity: number }>(
    "SELECT dish_id, name, unit_price, quantity FROM order_items WHERE order_id = $1 ORDER BY dish_id", [orderId]);
  return rows;
}

export async function trackOrder(db: Queryable, user: UserProfile, orderId?: string) {
  const o = await syncOrder(db, await loadOrder(db, user, orderId));
  return orderView(o, await itemsOf(db, o.id));
}

export async function cancelOrder(db: Db, user: UserProfile, orderId: string) {
  return db.tx(async (tx) => {
    const o = await syncOrder(tx, await loadOrder(tx, user, orderId));
    if (!CANCELLABLE.includes(o.status))
      throw new DomainError("CANNOT_CANCEL", `Order ${o.id} is ${o.status}; orders can only be cancelled before the kitchen starts preparing.`, { status: o.status });
    await tx.query("UPDATE orders SET status = 'CANCELLED', cancelled_at = now() WHERE id = $1", [o.id]);
    await tx.query("INSERT INTO order_events (order_id, status, at) VALUES ($1, 'CANCELLED', now()) ON CONFLICT DO NOTHING", [o.id]);
    const updated = await loadOrder(tx, user, o.id);
    return orderView(updated, await itemsOf(tx, o.id));
  });
}

/** Recent orders, newest first: powers "your usual from ...?" suggestions. */
export async function listOrders(db: Queryable, user: UserProfile, limit = 10) {
  const { rows } = await db.query<OrderRow>(`${ORDER_SELECT} WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT $2`, [user.id, limit]);
  const out = [];
  for (const row of rows) {
    const o = await syncOrder(db, row);
    out.push(orderView(o, await itemsOf(db, o.id)));
  }
  return out;
}

/** Ticker for long-running servers: advances every active order. */
export async function advanceActiveOrders(db: Queryable) {
  const { rows } = await db.query<OrderRow>(`${ORDER_SELECT} WHERE o.status NOT IN ('DELIVERED', 'CANCELLED')`);
  for (const o of rows) await syncOrder(db, o);
  return rows.length;
}
