// Group orders (bonus): a host opens a group and shares a link; friends who open it
// (signed in) add dishes from ANY open restaurant in the host's city: one person's
// chaat from Chaat Hub, another's biryani from Biryani Express, all in one group order.
// Rules, all in code:
//  - Each item is checked against the profile of the person who ADDED it, so a
//    friend's peanut allergy protects the friend, and the host's veg diet does not
//    stop a friend ordering chicken for themselves.
//  - Every restaurant must be open and in the HOST's city: the food goes to the host.
//  - Only the host can preview and place, through the same confirmation-id rules as a
//    normal order (single use, expiry, fingerprint of every item and price, ₹2,000 ack
//    on the combined total).
//  - Placing creates one order per restaurant (each kitchen cooks and delivers on its
//    own), all in one transaction: all of them or none. They stay linked to the group.
//  - Any change after the preview (someone adds a samosa) invalidates it.
import { createHash, randomBytes } from "node:crypto";
import type { Db, Queryable } from "../db/client.js";
import { getDish, getMenu, getRestaurant, searchRestaurants, type DishRow, type RestaurantRow } from "./catalog.js";
import { lockCart, MAX_QUANTITY_PER_ITEM } from "./cart.js";
import { DomainError } from "./errors.js";
import { etaMinutes } from "./eta.js";
import { checkDish } from "./guardrails.js";
import { cancelOrdersTogether, consumeConfirmation, insertOrder, issueConfirmation, trackOrder } from "./orders.js";
import type { UserProfile } from "./profile.js";
import { toProfile } from "./users.js";

const GROUP_TTL_HOURS = 24;

interface GroupRow {
  id: string; host_user_id: string; restaurant_id: string | null; status: "OPEN" | "PLACED" | "CANCELLED";
  order_id: string | null; expires_at: Date;
}
interface ItemRow {
  user_id: string; member_name: string; dish_id: string; quantity: number; d: DishRow; r: RestaurantRow;
}

async function loadGroup(db: Queryable, groupId: string, lock = ""): Promise<GroupRow> {
  const { rows } = await db.query<GroupRow>(`SELECT * FROM group_orders WHERE id = $1 ${lock}`, [groupId.trim()]);
  if (!rows[0]) throw new DomainError("NOT_FOUND", "No such group order. Check the link.");
  return rows[0];
}

function assertOpen(g: GroupRow) {
  if (g.status !== "OPEN") throw new DomainError("GROUP_CLOSED", `This group order is ${g.status.toLowerCase()}.`);
  if (new Date(g.expires_at) <= new Date()) throw new DomainError("GROUP_CLOSED", "This group order link has expired.");
}

async function hostOf(db: Queryable, g: GroupRow): Promise<UserProfile> {
  const { rows } = await db.query("SELECT * FROM users u WHERE u.id = $1", [g.host_user_id]);
  return toProfile(rows[0] as never);
}

/**
 * A member as seen from the group: their own diet and allergens, but the host's city
 * and address, because that is where the food goes (search, menus and ETAs use it).
 */
const atHostsAddress = (member: UserProfile, host: UserProfile): UserProfile => ({ ...member, city: host.city, address: host.address });

async function itemsOf(db: Queryable, groupId: string): Promise<ItemRow[]> {
  const { rows } = await db.query<ItemRow>(
    `SELECT gi.user_id, u.name AS member_name, gi.dish_id, gi.quantity, row_to_json(d.*) AS d, row_to_json(r.*) AS r
     FROM group_items gi JOIN users u ON u.id = gi.user_id JOIN dishes d ON d.id = gi.dish_id JOIN restaurants r ON r.id = d.restaurant_id
     WHERE gi.group_id = $1 ORDER BY u.name, gi.user_id, gi.dish_id`,
    [groupId],
  );
  return rows;
}

/** What the host is agreeing to: who ordered what, from where, at what price, to which address. */
function groupFingerprint(groupId: string, items: ItemRow[], host: UserProfile) {
  const payload = {
    group: groupId,
    items: items.map((i) => [i.user_id, i.dish_id, i.quantity, i.d.price]),
    address: [host.address.line, host.address.lat, host.address.lng],
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/** The amount the host pays: always computed from the same item rows the fingerprint covers. */
function itemsTotal(items: ItemRow[]) {
  return items.reduce((s, i) => s + i.d.price * i.quantity, 0);
}

/** Items split by restaurant, in the order they first appear, with each kitchen's subtotal and ETA. */
function byRestaurant(items: ItemRow[], host: UserProfile) {
  const parts = new Map<string, { r: RestaurantRow; items: ItemRow[] }>();
  for (const i of items) {
    const p = parts.get(i.r.id) ?? { r: i.r, items: [] };
    p.items.push(i);
    parts.set(i.r.id, p);
  }
  return [...parts.values()].map((p) => ({
    ...p,
    subtotal: itemsTotal(p.items),
    eta_minutes: etaMinutes(Math.max(...p.items.map((i) => i.d.prep_minutes)), p.r, host.address),
  }));
}

/** Re-checks every item against its adder's CURRENT profile, and every restaurant against the host. */
async function revalidate(db: Queryable, host: UserProfile, items: ItemRow[]) {
  if (items.length === 0) throw new DomainError("EMPTY_CART", "Nobody has added anything yet.");
  for (const i of items) {
    const dish = await getDish(db, i.dish_id);
    // Each restaurant must still be open and deliver to the host (the food goes to them)...
    if (!dish.r.is_open) throw new DomainError("RESTAURANT_CLOSED", `${dish.r.name} is closed right now and cannot take orders`);
    if (dish.r.city !== host.city) throw new DomainError("OUT_OF_CITY", `${dish.r.name} does not deliver to ${host.city}`);
    // ...and the dish must still be safe for whoever added it (their profile may have changed).
    const { rows } = await db.query("SELECT * FROM users u WHERE u.id = $1", [i.user_id]);
    const member = toProfile(rows[0] as never);
    const verdict = checkDish(member, dish);
    if (!verdict.allowed)
      throw new DomainError(verdict.codes.some((c) => c.startsWith("ALLERGEN")) ? "ALLERGEN_CONFLICT" : "DIET_CONFLICT",
        `Blocked for ${member.name}: ${verdict.reasons.join("; ")}`, { dish_id: dish.id, member: member.name });
  }
}

/** A restaurant a group may order from: open, and in the host's city. */
function assertOrderableFor(host: UserProfile, r: RestaurantRow) {
  if (r.city !== host.city) throw new DomainError("OUT_OF_CITY", `${r.name} is in ${r.city}; this group delivers in ${host.city}`);
  if (!r.is_open) throw new DomainError("RESTAURANT_CLOSED", `${r.name} is closed right now and cannot take orders`);
}

/**
 * Starts a group. No restaurant is fixed: members pick from any open restaurant in the
 * host's city. A starting restaurant can be given (to open its menu first).
 */
export async function createGroup(db: Queryable, host: UserProfile, startRestaurantId?: string) {
  let start: string | null = null;
  if (startRestaurantId) {
    const r = await getRestaurant(db, startRestaurantId);
    assertOrderableFor(host, r);
    start = r.id;
  }
  const id = `grp_${randomBytes(6).toString("base64url")}`;
  await db.query(
    "INSERT INTO group_orders (id, host_user_id, restaurant_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))",
    [id, host.id, start, GROUP_TTL_HOURS],
  );
  return viewGroup(db, host, id);
}

/** The orders a placed group turned into: one per restaurant. */
async function groupOrderIds(db: Queryable, groupId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>("SELECT id FROM orders WHERE group_id = $1 ORDER BY placed_at, id", [groupId]);
  return rows.map((r) => r.id);
}

export async function viewGroup(db: Queryable, viewer: UserProfile, groupId: string) {
  const g = await loadGroup(db, groupId);
  const host = await hostOf(db, g);
  const items = await itemsOf(db, g.id);
  const isHost = viewer.id === host.id;

  type MemberItem = { dish_id: string; name: string; restaurant: { id: string; name: string }; unit_price: number; quantity: number; line_total: number };
  const members = new Map<string, { user_id: string; name: string; items: MemberItem[]; subtotal: number }>();
  members.set(host.id, { user_id: host.id, name: host.name, items: [], subtotal: 0 });
  for (const i of items) {
    const m = members.get(i.user_id) ?? { user_id: i.user_id, name: i.member_name, items: [], subtotal: 0 };
    m.items.push({ dish_id: i.dish_id, name: i.d.name, restaurant: { id: i.r.id, name: i.r.name }, unit_price: i.d.price, quantity: i.quantity, line_total: i.d.price * i.quantity });
    m.subtotal += i.d.price * i.quantity;
    members.set(i.user_id, m);
  }
  // Placed: one order per restaurant. Only the host can cancel (they're on the host's account).
  const orders = [];
  for (const id of await groupOrderIds(db, g.id)) {
    const o = await trackOrder(db, host, id);
    orders.push({ ...o, can_cancel: o.can_cancel && isHost });
  }

  // Once placed, the orders are the record of what was bought. A friend who deletes their
  // account takes their rows in group_items with them, but the host still paid for those dishes.
  const gone = orders.flatMap((o) => o.items.map((i) => {
    const left = items.filter((x) => x.dish_id === i.dish_id).reduce((s, x) => s + x.quantity, 0);
    return { dish_id: i.dish_id, name: i.name, restaurant: o.restaurant, unit_price: i.unit_price, quantity: i.quantity - left, line_total: i.unit_price * (i.quantity - left) };
  })).filter((i) => i.quantity > 0);
  if (gone.length) members.set("deleted", { user_id: "deleted", name: "Deleted account", items: gone, subtotal: gone.reduce((s, i) => s + i.line_total, 0) });
  const parts = byRestaurant(items, host).map((p) => ({ id: p.r.id, name: p.r.name, cuisine: p.r.cuisine, is_open: p.r.is_open, subtotal: p.subtotal, eta_minutes: p.eta_minutes }));
  for (const o of orders) {
    const part = parts.find((p) => p.id === o.restaurant.id);
    if (part) part.subtotal = o.total;
    else {
      const r = await getRestaurant(db, o.restaurant.id);
      parts.push({ id: r.id, name: r.name, cuisine: r.cuisine, is_open: r.is_open, subtotal: o.total, eta_minutes: o.eta_minutes });
    }
  }

  return {
    group_id: g.id,
    status: g.status,
    expires_at: new Date(g.expires_at).toISOString(),
    is_host: isHost,
    host: { name: host.name, deliver_to: host.address.line, city: host.city },
    start_restaurant_id: g.restaurant_id,
    members: [...members.values()],
    restaurants: parts,
    total: orders.length ? orders.reduce((s, o) => s + o.total, 0) : itemsTotal(items),
    // Everything arrives when the slowest kitchen's order does.
    eta_minutes: parts.length ? Math.max(...parts.map((p) => p.eta_minutes)) : null,
    orders,
    // Orders already cancelled one by one don't stop the rest from being cancelled together.
    can_cancel: isHost && orders.some((o) => o.status !== "CANCELLED") && orders.every((o) => o.status === "CANCELLED" || o.can_cancel),
  };
}

/**
 * What a member can add, searched by dish, cuisine or restaurant: open places in the host's
 * city, dishes filtered for the member. A dish comes with its restaurant's name; anything that
 * isn't available comes with a `message` saying so, and the closest dishes that are.
 */
export async function groupSearch(db: Queryable, member: UserProfile, groupId: string, query?: string) {
  const g = await loadGroup(db, groupId);
  const host = await hostOf(db, g);
  const typed = query?.trim();
  const found = await searchRestaurants(db, atHostsAddress(member, host), { ...(typed ? { query: typed } : {}), limit: 20 }, true);
  const { matched_by, message, dishes, hidden_for_your_profile } = found.by_hand!;
  // Without a single known word, the "closest" dishes would only be the city's top rated ones.
  const closest = matched_by === "dish" && found.when_nothing_matches ? found.when_nothing_matches.closest_dishes : [];
  return {
    city: found.city, matched_by, message, dishes, hidden_for_your_profile, closest_dishes: closest,
    restaurants: matched_by === "restaurant" ? found.results.map(({ top_dishes: _dishes, hidden_for_your_profile: _hidden, ...r }) => r) : [],
  };
}

/** One restaurant's menu, filtered for the viewing member's own diet and allergens, with ETAs to the host. */
export async function groupMenu(db: Queryable, member: UserProfile, groupId: string, restaurantId: string) {
  const g = await loadGroup(db, groupId);
  const host = await hostOf(db, g);
  const r = await getRestaurant(db, restaurantId);
  if (r.city !== host.city) throw new DomainError("OUT_OF_CITY", `${r.name} is in ${r.city}; this group delivers in ${host.city}`);
  return getMenu(db, atHostsAddress(member, host), r.id);
}

/** Sets a member's quantity for a dish (0 removes). Any open restaurant in the host's city. */
/**
 * Sets how many of a dish the caller has in the group (0 removes it). The host may also
 * remove another member's dish by naming them in `member_id`: a dish that member can no
 * longer have (they changed their diet) would otherwise block checkout for good.
 */
export async function setGroupItem(db: Db, member: UserProfile, groupId: string, input: { dish_id: string; quantity: number; member_id?: string }) {
  const dishId = input.dish_id.trim().toUpperCase();
  if (input.quantity !== 0 && (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > MAX_QUANTITY_PER_ITEM))
    throw new DomainError("QUANTITY_LIMIT", `Quantity must be between 0 and ${MAX_QUANTITY_PER_ITEM}`);
  // The open-check and the write happen in one transaction that holds a share lock on
  // the group row. Checkout takes FOR UPDATE on that row, so an add racing a checkout
  // either lands before it (and is in the order) or waits and then sees GROUP_CLOSED.
  const gid = await db.tx(async (tx) => {
    const g = await loadGroup(tx, groupId, "FOR SHARE");
    assertOpen(g);
    const owner = input.member_id ?? member.id;
    if (owner !== member.id) {
      if (g.host_user_id !== member.id) throw new DomainError("NOT_GROUP_HOST", "Only the person who started this group order can remove someone else's dish.");
      if (input.quantity !== 0) throw new DomainError("QUANTITY_LIMIT", "You can remove someone else's dish, but not change how many they get.");
    }
    if (input.quantity === 0) {
      await tx.query("DELETE FROM group_items WHERE group_id = $1 AND user_id = $2 AND dish_id = $3", [g.id, owner, dishId]);
      return g.id;
    }
    const host = await hostOf(tx, g);
    const dish = await getDish(tx, dishId);
    assertOrderableFor(host, dish.r);
    const verdict = checkDish(member, dish); // the adder's own profile
    if (!verdict.allowed)
      throw new DomainError(verdict.codes.some((c) => c.startsWith("ALLERGEN")) ? "ALLERGEN_CONFLICT" : "DIET_CONFLICT",
        `Blocked: ${verdict.reasons.join("; ")}`, { dish_id: dish.id, reasons: verdict.codes });
    await tx.query(
      `INSERT INTO group_items (group_id, user_id, dish_id, quantity) VALUES ($1, $2, $3, $4)
       ON CONFLICT (group_id, user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [g.id, member.id, dish.id, input.quantity],
    );
    return g.id;
  });
  return viewGroup(db, member, gid);
}

function requireHost(g: GroupRow, user: UserProfile) {
  if (g.host_user_id !== user.id) throw new DomainError("NOT_GROUP_HOST", "Only the person who started this group order can check out.");
}

export async function previewGroupOrder(db: Queryable, host: UserProfile, groupId: string) {
  const g = await loadGroup(db, groupId);
  requireHost(g, host);
  assertOpen(g);
  const items = await itemsOf(db, g.id);
  await revalidate(db, host, items);
  // The total comes from `items`, the same rows the fingerprint covers, never from a
  // second read (a friend's add in between would otherwise be charged but not ordered).
  const total = itemsTotal(items);
  const conf = await issueConfirmation(db, host.id, groupFingerprint(g.id, items, host), total);
  const parts = byRestaurant(items, host);
  return {
    confirmation_id: conf.id,
    expires_at: conf.expiresAt,
    restaurants: parts.map((p) => ({
      id: p.r.id, name: p.r.name, subtotal: p.subtotal, eta_minutes: p.eta_minutes,
      items: p.items.map((i) => ({ dish_id: i.dish_id, name: i.d.name, member: i.member_name, unit_price: i.d.price, quantity: i.quantity, line_total: i.d.price * i.quantity })),
    })),
    total,
    eta_minutes: Math.max(...parts.map((p) => p.eta_minutes)),
    deliver_to: host.address.line,
    high_value: conf.highValue,
  };
}

/** Places the group: one order per restaurant, all in one transaction (all or none). */
export async function placeGroupOrder(db: Db, host: UserProfile, groupId: string, input: { confirmation_id: string; acknowledge_total?: number }) {
  const gid = await db.tx(async (tx) => {
    // The same per-user lock the cart checkout takes, and first: placing a cart order and a
    // group order at once would otherwise each hold its own confirmation and wait for the
    // other's (consumeConfirmation retires the user's other previews), a deadlock on Postgres.
    await lockCart(tx, host.id);
    const g = await loadGroup(tx, groupId, "FOR UPDATE");
    requireHost(g, host);
    assertOpen(g);
    let items: ItemRow[] = [];
    const conf = await consumeConfirmation(tx, host.id, input, async () => {
      items = await itemsOf(tx, g.id);
      await revalidate(tx, host, items);
      return groupFingerprint(g.id, items, host);
    });
    // Charge exactly what is being ordered. The fingerprint pins items and prices, so this
    // equals the previewed total; refuse rather than charge a different amount.
    if (itemsTotal(items) !== conf.total)
      throw new DomainError("CART_CHANGED", "The group order changed after the preview. Preview it again and re-confirm.");
    const ids: string[] = [];
    for (const part of byRestaurant(items, host)) {
      const id = await insertOrder(tx, host, {
        restaurant: part.r,
        items: part.items.map((i) => ({ dish_id: i.dish_id, name: i.d.name, unit_price: i.d.price, quantity: i.quantity, prep_minutes: i.d.prep_minutes })),
        total: part.subtotal,
        confirmationId: conf.id,
      });
      await tx.query("UPDATE orders SET group_id = $2 WHERE id = $1", [id, g.id]);
      ids.push(id);
    }
    await tx.query("UPDATE group_orders SET status = 'PLACED', order_id = $2 WHERE id = $1", [g.id, ids[0]]);
    return g.id;
  });
  return viewGroup(db, host, gid);
}

/**
 * Cancels the whole group order: every restaurant's order, or none (only while all of
 * them can still be cancelled, i.e. before any kitchen starts preparing).
 */
export async function cancelGroupOrder(db: Db, host: UserProfile, groupId: string) {
  const g = await loadGroup(db, groupId);
  requireHost(g, host);
  if (g.status === "CANCELLED") throw new DomainError("CANNOT_CANCEL", "This group order is already cancelled.");
  if (g.status !== "PLACED") throw new DomainError("CANNOT_CANCEL", `This group order is ${g.status.toLowerCase()}.`);
  // One transaction: a crash halfway can't leave a "placed" group whose orders are all cancelled.
  await cancelOrdersTogether(db, host, await groupOrderIds(db, g.id),
    (tx) => tx.query("UPDATE group_orders SET status = 'CANCELLED' WHERE id = $1", [g.id]),
    (tx) => tx.query("SELECT id FROM group_orders WHERE id = $1 FOR UPDATE", [g.id]));
  return viewGroup(db, host, g.id);
}
