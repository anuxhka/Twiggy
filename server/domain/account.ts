// Deleting an account: the person's profile, tokens, cart, orders, group orders and chats,
// all in one transaction, so a failure part-way leaves everything as it was.
import type { Db } from "../db/client.js";
import { DEMO_LOGIN } from "../db/seed.js";
import { lockCart } from "./cart.js";
import { DomainError } from "./errors.js";
import { activeOrders } from "./orders.js";
import type { UserProfile } from "./profile.js";
import { AuthError, verifyPassword } from "./users.js";

export async function deleteAccount(db: Db, user: UserProfile, password: string): Promise<void> {
  // Everyone shares the demo login, so one visitor must not remove it for the rest.
  if (user.email === DEMO_LOGIN.email) throw new AuthError("The shared demo account can't be deleted. Sign up for your own to try this.", 403);
  if (user.isEval) throw new AuthError("Test accounts have no password, so they can't be deleted here. Their token expires by itself.", 403);
  // The password again, not just the token: a borrowed or stolen session can't wipe the account.
  // 403, not 401: the login is still good, only this request is refused.
  await verifyPassword(db, user.email, password).catch((err) => {
    throw err instanceof AuthError ? new AuthError("That password isn't right. Nothing was deleted.", 403) : err;
  });

  await db.tx(async (tx) => {
    // Same lock order as checkout (cart, then user), so an order can't slip in half-way.
    await lockCart(tx, user.id);
    await tx.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [user.id]);
    const [active] = await activeOrders(tx, user);
    if (active)
      throw new DomainError("ORDER_ACTIVE", `Your order from ${active.restaurant_name} is still on its way. Delete your account once it has arrived, or cancel it first.`, { order_id: active.id });
    // Orders and group orders point at each other, so untie them before removing either.
    await tx.query("UPDATE group_orders SET order_id = NULL WHERE host_user_id = $1", [user.id]);
    await tx.query("DELETE FROM orders WHERE user_id = $1", [user.id]);
    await tx.query("DELETE FROM group_orders WHERE host_user_id = $1", [user.id]);
    // Everything else (tokens, cart, confirmations, chats, dishes in friends' groups) goes with the user row.
    await tx.query("DELETE FROM users WHERE id = $1", [user.id]);
  });
}
