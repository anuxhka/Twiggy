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
import { assertOrderable, lockCart, viewCart, type CartView } from "./cart.js";
import { getDish } from "./catalog.js";
import { DomainError } from "./errors.js";
import { canVerifyAllergen } from "./guardrails.js";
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
  const restaurants = new Set<string>();
  for (const item of cart.items) {
    const dish = await getDish(db, item.dish_id);
    assertOrderable(user, dish, dish.r);
    restaurants.add(dish.restaurant_id);
  }
  // One order is one restaurant. Cart writes are serialised so this should never
  // happen; refusing here means a mixed cart can never become an order.
  if (restaurants.size > 1)
    throw new DomainError("CART_CONFLICT", "The cart has dishes from more than one restaurant. Remove the extra ones and preview again.");
}

// ---------- shared by cart checkout and group checkout ----------

/** Mints a confirmation id for exactly this content (fingerprint) and total. */
export async function issueConfirmation(db: Queryable, userId: string, fingerprint: string, total: number) {
  const id = newId("cnf");
  const highValue = total > config.highValueThreshold;
  const { rows } = await db.query<{ expires_at: Date }>(
    `INSERT INTO order_confirmations (id, user_id, cart_fingerprint, total, high_value, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) RETURNING expires_at`,
    [id, userId, fingerprint, total, highValue, config.confirmationTtlSeconds],
  );
  return { id, highValue, expiresAt: new Date(rows[0]!.expires_at).toISOString() };
}

interface ConfirmationRow {
  id: string; cart_fingerprint: string; total: number; high_value: boolean; expires_at: Date; used_at: Date | null;
}

/**
 * Checks and consumes a confirmation id inside a transaction. currentFingerprint
 * is computed from what is about to be ordered right now; it must equal the one
 * the user was shown at preview time.
 */
export async function consumeConfirmation(
  tx: Queryable,
  userId: string,
  input: { confirmation_id: string; acknowledge_total?: number },
  currentFingerprint: () => Promise<string>,
) {
  const { rows } = await tx.query<ConfirmationRow>(
    "SELECT * FROM order_confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE",
    [input.confirmation_id?.trim(), userId],
  );
  const conf = rows[0];
  if (!conf)
    throw new DomainError("CONFIRMATION_INVALID", "Unknown confirmation_id. Call preview_order, show the preview to the user and get their yes first.");
  if (conf.used_at) {
    // Usually a retry after the "placed" reply was lost: say which order it became, so the
    // caller shows that one instead of ordering again.
    const { rows: placed } = await tx.query<{ id: string }>("SELECT id FROM orders WHERE confirmation_id = $1 AND user_id = $2 ORDER BY placed_at", [conf.id, userId]);
    const ids = placed.map((o) => o.id);
    throw ids.length
      ? new DomainError("CONFIRMATION_USED", `This confirmation_id was already used: it placed order ${ids.join(", ")}. Nothing new was ordered.`, { order_ids: ids })
      : new DomainError("CONFIRMATION_USED", "This confirmation_id was already used. Each order needs a fresh preview_order.");
  }
  if (new Date(conf.expires_at) <= new Date())
    throw new DomainError("CONFIRMATION_EXPIRED", "This confirmation_id has expired. Call preview_order again and re-confirm with the user.");
  if ((await currentFingerprint()) !== conf.cart_fingerprint)
    throw new DomainError("CART_CHANGED", "The cart or address changed after the preview. Call preview_order again and re-confirm with the user.");
  if (conf.high_value && input.acknowledge_total !== conf.total)
    throw new DomainError("HIGH_VALUE_ACK_REQUIRED",
      `Orders above ₹${config.highValueThreshold} need a second confirmation. Ask the user to confirm ₹${conf.total} again, then pass acknowledge_total=${conf.total}.`,
      { total: conf.total });

  // Consume the id. The WHERE used_at IS NULL makes this safe even under a race.
  const used = await tx.query("UPDATE order_confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id", [conf.id]);
  if (used.rows.length === 0) throw new DomainError("CONFIRMATION_USED", "This confirmation_id was already used.");
  // Placing an order retires the user's other open previews too: an older preview of
  // the same cart must not place a second order the user never saw.
  await tx.query("UPDATE order_confirmations SET used_at = now() WHERE user_id = $1 AND used_at IS NULL AND id <> $2", [userId, conf.id]);
  return conf;
}

/** Writes the order, its items and the PLACED event. Same items merged by dish. */
export async function insertOrder(
  tx: Queryable,
  user: UserProfile,
  o: { restaurant: { id: string; lat: number; lng: number }; items: { dish_id: string; name: string; unit_price: number; quantity: number; prep_minutes: number }[]; total: number; confirmationId: string },
) {
  const id = newId("ord");
  const prep = Math.max(...o.items.map((i) => i.prep_minutes));
  await tx.query(
    `INSERT INTO orders (id, user_id, restaurant_id, status, total, delivery_address, prep_minutes, travel_minutes, confirmation_id)
     VALUES ($1, $2, $3, 'PLACED', $4, $5, $6, $7, $8)`,
    // The address comes from the user's profile, never from tool input or restaurant text.
    [id, user.id, o.restaurant.id, o.total, JSON.stringify(user.address), prep, travelMinutes(o.restaurant, user.address), o.confirmationId],
  );
  const merged = new Map<string, { name: string; unit_price: number; quantity: number }>();
  for (const i of o.items) {
    const m = merged.get(i.dish_id);
    if (m) m.quantity += i.quantity;
    else merged.set(i.dish_id, { name: i.name, unit_price: i.unit_price, quantity: i.quantity });
  }
  for (const [dishId, i] of merged)
    await tx.query("INSERT INTO order_items (order_id, dish_id, name, unit_price, quantity) VALUES ($1, $2, $3, $4, $5)",
      [id, dishId, i.name, i.unit_price, i.quantity]);
  await tx.query("INSERT INTO order_events (order_id, status, at) SELECT id, 'PLACED', placed_at FROM orders WHERE id = $1", [id]);
  return id;
}

// ---------- cart checkout ----------

const DIET_CHECK: Partial<Record<UserProfile["diet"], string>> = { veg: "Vegetarian", jain: "Jain-friendly", eggetarian: "No meat" };

/**
 * "Why it's safe": what the server just verified for this cart, as short labels for
 * the preview card. Only called after revalidateCart passed, so the diet, allergen,
 * and open checks hold by construction; the budget is the one soft check.
 */
export function safetyChecks(user: UserProfile, total: number): { label: string; ok: boolean }[] {
  const diet = DIET_CHECK[user.diet];
  return [
    ...(diet ? [{ label: diet, ok: true }] : []),
    // A tick only for what the menus let us check; the rest is said plainly.
    ...user.allergens.map((a) => (canVerifyAllergen(a)
      ? { label: `No ${a.replace(/_/g, " ")}`, ok: true }
      : { label: `Can't check for ${a.replace(/_/g, " ")}: menus don't list it`, ok: false })),
    { label: "Restaurant open", ok: true },
    total > user.budget
      ? { label: `Above your ₹${user.budget} budget`, ok: false }
      : { label: `Within your ₹${user.budget} budget`, ok: true },
  ];
}

export async function previewOrder(db: Queryable, user: UserProfile) {
  const cart = await viewCart(db, user);
  await revalidateCart(db, user, cart);

  const { id, expiresAt, highValue } = await issueConfirmation(db, user.id, cartFingerprint(cart, user), cart.total);

  const mustDo = [
    "Show this preview to the user and wait for an explicit yes before calling place_order.",
    ...(highValue
      ? [`Total ₹${cart.total} is above ₹${config.highValueThreshold}: ask the user to confirm this amount a second time, then call place_order with acknowledge_total=${cart.total}.`]
      : []),
    // An assistant that only relays the total would leave the user to notice this themselves.
    ...(user.allergens.some((a) => !canVerifyAllergen(a))
      ? [`Menus don't list ${user.allergens.filter((a) => !canVerifyAllergen(a)).map((a) => a.replace(/_/g, " ")).join(" or ")}, so Twiggy can't check these dishes for it: tell the user that before asking for the yes.`]
      : []),
    ...(cart.total > user.budget ? [`Total ₹${cart.total} is above the user's usual budget of ₹${user.budget}: tell them that before asking for the yes.`] : []),
  ];
  return {
    confirmation_id: id,
    expires_at: expiresAt,
    expires_in_seconds: config.confirmationTtlSeconds,
    restaurant: cart.restaurant,
    items: cart.items.map(({ dish_id, name, unit_price, quantity, line_total, spice_level, allergens }) => ({ dish_id, name, unit_price, quantity, line_total, spice_level, allergens })),
    total: cart.total,
    currency: "INR",
    eta_minutes: cart.eta_minutes,
    deliver_to: user.address.line,
    high_value: highValue,
    over_budget: cart.total > user.budget,
    budget: user.budget,
    safety_checks: safetyChecks(user, cart.total),
    next_steps: mustDo,
  };
}

export async function placeOrder(
  db: Db,
  user: UserProfile,
  input: { confirmation_id: string; acknowledge_total?: number },
) {
  const orderId = await db.tx(async (tx) => {
    await lockCart(tx, user.id); // no cart edit can slip in between the check and the order
    let cart!: CartView;
    const conf = await consumeConfirmation(tx, user.id, input, async () => {
      cart = await viewCart(tx, user);
      await revalidateCart(tx, user, cart);
      return cartFingerprint(cart, user);
    });
    const { rows } = await tx.query<{ dish_id: string; prep_minutes: number; lat: number; lng: number }>(
      `SELECT d.id AS dish_id, d.prep_minutes, r.lat, r.lng FROM cart_items ci
       JOIN dishes d ON d.id = ci.dish_id JOIN restaurants r ON r.id = d.restaurant_id WHERE ci.user_id = $1`,
      [user.id],
    );
    if (rows.length === 0) throw new DomainError("CART_CHANGED", "The cart changed after the preview. Call preview_order again and re-confirm with the user.");
    const prepOf = new Map(rows.map((r) => [r.dish_id, r.prep_minutes]));
    const id = await insertOrder(tx, user, {
      restaurant: { id: cart.restaurant!.id, lat: rows[0]!.lat, lng: rows[0]!.lng },
      items: cart.items.map((i) => ({ ...i, prep_minutes: prepOf.get(i.dish_id)! })),
      total: cart.total,
      confirmationId: conf.id,
    });
    await tx.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    return id;
  });
  return trackOrder(db, user, orderId);
}

interface OrderRow {
  id: string; user_id: string; restaurant_id: string; restaurant_name: string; status: OrderStatus; total: number;
  delivery_address: { line: string }; prep_minutes: number; travel_minutes: number; placed_at: Date; cancelled_at: Date | null;
  group_id: string | null;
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
    // A cancelled order keeps the steps it had reached (e.g. ACCEPTED) before the cancel.
    timeline: cancelled
      ? [
          ...simulate(new Date(o.placed_at), o.prep_minutes, o.travel_minutes, new Date(o.cancelled_at!), config.simSpeed).timeline.filter((t) => t.reached),
          { status: "CANCELLED", at: new Date(o.cancelled_at!).toISOString(), reached: true },
        ]
      : sim.timeline,
    can_cancel: CANCELLABLE.includes(o.status),
    /** Set when this is one restaurant's part of a group order: it holds friends' dishes too. */
    group_id: o.group_id ?? null,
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
  // Cancelling needs an explicit id: "" must never fall back to "your latest order".
  if (!orderId?.trim()) throw new DomainError("NOT_FOUND", "Say which order to cancel (order_id).");
  return db.tx(async (tx) => {
    // Part of a group order: take the group's row lock first. Two of its orders cancelled
    // at the same moment would each see the other as still live and leave the group "placed".
    const { rows: own } = await tx.query<{ group_id: string | null }>("SELECT group_id FROM orders WHERE id = $1 AND user_id = $2", [orderId.trim(), user.id]);
    if (own[0]?.group_id) await tx.query("SELECT id FROM group_orders WHERE id = $1 FOR UPDATE", [own[0].group_id]);
    const o = await syncOrder(tx, await loadOrder(tx, user, orderId));
    if (o.status === "CANCELLED") throw new DomainError("CANNOT_CANCEL", `Order ${o.id} is already cancelled.`, { status: o.status });
    if (!CANCELLABLE.includes(o.status))
      throw new DomainError("CANNOT_CANCEL", `Order ${o.id} is ${o.status}; orders can only be cancelled before the kitchen starts preparing.`, { status: o.status });
    await tx.query("UPDATE orders SET status = 'CANCELLED', cancelled_at = now() WHERE id = $1", [o.id]);
    await tx.query("INSERT INTO order_events (order_id, status, at) VALUES ($1, 'CANCELLED', now()) ON CONFLICT DO NOTHING", [o.id]);
    // The last live order of a group order: the group is cancelled too, not left "placed".
    if (o.group_id)
      await tx.query("UPDATE group_orders SET status = 'CANCELLED' WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM orders WHERE group_id = $1 AND status <> 'CANCELLED')", [o.group_id]);
    const updated = await loadOrder(tx, user, o.id);
    return orderView(updated, await itemsOf(tx, o.id));
  });
}

/**
 * Cancels several orders as one (a group order's per-restaurant orders): all of them,
 * or none if any kitchen has already started preparing. Ones already cancelled on their own
 * are skipped. `first` and `alsoDo` run in the same transaction, before and after.
 */
export async function cancelOrdersTogether(db: Db, user: UserProfile, orderIds: string[], alsoDo?: (tx: Queryable) => Promise<unknown>, first?: (tx: Queryable) => Promise<unknown>) {
  if (orderIds.length === 0) throw new DomainError("NOT_FOUND", "There are no orders to cancel.");
  return db.tx(async (tx) => {
    await first?.(tx); // e.g. the group's row lock, taken before any order row (same order as cancelOrder)
    const all = [];
    for (const id of orderIds) all.push(await syncOrder(tx, await loadOrder(tx, user, id)));
    const orders = all.filter((o) => o.status !== "CANCELLED");
    const started = orders.find((o) => !CANCELLABLE.includes(o.status));
    if (started)
      throw new DomainError("CANNOT_CANCEL",
        `${started.restaurant_name} has already started (${started.status}), so this order can no longer be cancelled.`, { status: started.status });
    for (const o of orders) {
      await tx.query("UPDATE orders SET status = 'CANCELLED', cancelled_at = now() WHERE id = $1", [o.id]);
      await tx.query("INSERT INTO order_events (order_id, status, at) VALUES ($1, 'CANCELLED', now()) ON CONFLICT DO NOTHING", [o.id]);
    }
    await alsoDo?.(tx);
  });
}

/** Recent orders, newest first: powers "your usual from ...?" suggestions. */
export async function listOrders(db: Queryable, user: UserProfile, limit = 10, opts: { ownOnly?: boolean } = {}) {
  // ownOnly leaves out group orders: they sit on the host's account but hold friends'
  // dishes, which are not the host's taste and may not be safe for the host.
  const { rows } = await db.query<OrderRow>(`${ORDER_SELECT} WHERE o.user_id = $1${opts.ownOnly ? " AND o.group_id IS NULL" : ""} ORDER BY o.placed_at DESC LIMIT $2`, [user.id, limit]);
  const out = [];
  for (const row of rows) {
    const o = await syncOrder(db, row);
    out.push(orderView(o, await itemsOf(db, o.id)));
  }
  return out;
}

/** This user's orders that are neither delivered nor cancelled yet. */
export async function activeOrders(db: Queryable, user: UserProfile): Promise<OrderRow[]> {
  const { rows } = await db.query<OrderRow>(`${ORDER_SELECT} WHERE o.user_id = $1 AND o.status NOT IN ('DELIVERED', 'CANCELLED')`, [user.id]);
  const synced = [];
  for (const o of rows) synced.push(await syncOrder(db, o));
  return synced.filter((o) => o.status !== "DELIVERED");
}

/** Ticker for long-running servers: advances every active order. */
export async function advanceActiveOrders(db: Queryable) {
  const { rows } = await db.query<OrderRow>(`${ORDER_SELECT} WHERE o.status NOT IN ('DELIVERED', 'CANCELLED')`);
  for (const o of rows) await syncOrder(db, o);
  return rows.length;
}
