// Deleting an account removes everything of that person and nothing of anyone else.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import type { Db } from "../server/db/client.js";
import { DEMO_LOGIN } from "../server/db/seed.js";
import { testDb } from "./helpers.js";

let base = "", server: Server, db: Db;
const PASSWORD = "test-only-password-1";
const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const res = await fetch(`${base}/api${path}`, {
    method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};
const signup = async (name: string) => {
  const { body } = await call("POST", "/auth/signup", undefined, {
    phone: "9876543210",
    name, email: `${name}@delete.test`, password: PASSWORD, diet: "nonveg", allergens: [], city: "Bengaluru", budget: 2000,
    address_line: "12th Main, Indiranagar", lat: 12.97, lng: 77.64,
  });
  return { token: body.token as string, id: body.user.id as string };
};
const order = async (token: string) => {
  await call("POST", "/cart/items", token, { dish_id: "D0001" });
  const { confirmation_id } = (await call("POST", "/orders/preview", token)).body;
  return (await call("POST", "/orders", token, { confirmation_id })).body.order_id as string;
};
/** Rows holding this user's id, in every table that has a column pointing at a user. */
const rowsOf = async (id: string) => {
  const { rows: columns } = await db.query<{ t: string; c: string }>(
    `SELECT k.conrelid::regclass::text AS t, a.attname AS c FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
     WHERE k.contype = 'f' AND (k.confrelid = 'users'::regclass OR k.confrelid = 'carts'::regclass)`);
  expect(columns.length).toBeGreaterThanOrEqual(8);
  const left: string[] = [];
  for (const { t, c } of [...columns, { t: "users", c: "id" }])
    if ((await db.query(`SELECT 1 FROM ${t} WHERE ${c} = $1`, [id])).rows.length) left.push(t);
  return [...new Set(left)].sort();
};
beforeAll(async () => {
  db = await testDb();
  server = createApp(db).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

it("removes every trace of the person, logs them out everywhere, and leaves friends alone", async () => {
  const a = await signup("asha"), friend = await signup("friend");
  const mcp = (await call("POST", "/me/mcp-token", a.token)).body.token;
  const orderId = await order(a.token);
  await call("POST", `/orders/${orderId}/cancel`, a.token);
  // A placed group order (orders and groups point at each other), an open one, and dishes in the friend's.
  const hosted = (await call("POST", "/groups", a.token, {})).body.group_id;
  await call("PUT", `/groups/${hosted}/items`, a.token, { dish_id: "D0001", quantity: 1 });
  await call("PUT", `/groups/${hosted}/items`, friend.token, { dish_id: "D0001", quantity: 1 });
  const { confirmation_id } = (await call("POST", `/groups/${hosted}/preview`, a.token)).body;
  expect((await call("POST", `/groups/${hosted}/place`, a.token, { confirmation_id })).status).toBe(201);
  expect((await call("POST", `/groups/${hosted}/cancel`, a.token)).status).toBe(200);
  const friends = (await call("POST", "/groups", friend.token, {})).body.group_id;
  await call("PUT", `/groups/${friends}/items`, a.token, { dish_id: "D0001", quantity: 1 });
  await call("POST", "/cart/items", a.token, { dish_id: "D0001" });
  await db.query("INSERT INTO chat_sessions (id, user_id) VALUES (gen_random_uuid(), $1)", [a.id]);
  const friendsOrder = await order(friend.token);
  expect(await rowsOf(a.id)).toEqual(["auth_tokens", "cart_items", "carts", "chat_sessions", "group_items", "group_orders", "order_confirmations", "orders", "users"]);

  expect((await call("DELETE", "/me", a.token, { password: PASSWORD })).status).toBe(200);

  expect(await rowsOf(a.id)).toEqual([]);
  for (const token of [a.token, mcp]) expect((await call("GET", "/me", token)).status).toBe(401);
  expect((await call("POST", "/auth/login", undefined, { email: "asha@delete.test", password: PASSWORD })).status).toBe(401);
  expect((await call("GET", `/orders/${friendsOrder}`, friend.token)).status).toBe(200);
  expect((await call("GET", `/groups/${friends}`, friend.token)).body.members.map((m: any) => m.name)).toEqual(["friend"]);
  expect((await call("GET", `/groups/${hosted}`, friend.token)).status).toBe(404);
  expect((await signup("asha")).token).toBeTruthy(); // the email is free again
});

it("a placed group order still adds up after a friend deletes their account", async () => {
  const h = await signup("groupHost"), friend = await signup("leaver");
  const g = (await call("POST", "/groups", h.token, {})).body.group_id;
  await call("PUT", `/groups/${g}/items`, h.token, { dish_id: "D0001", quantity: 1 });
  await call("PUT", `/groups/${g}/items`, friend.token, { dish_id: "D0001", quantity: 2 });
  const { confirmation_id } = (await call("POST", `/groups/${g}/preview`, h.token)).body;
  expect((await call("POST", `/groups/${g}/place`, h.token, { confirmation_id })).status).toBe(201);
  const before = (await call("GET", `/groups/${g}`, h.token)).body;
  expect((await call("DELETE", "/me", friend.token, { password: PASSWORD })).status).toBe(200);
  const after = (await call("GET", `/groups/${g}`, h.token)).body;
  expect([after.total, after.restaurants]).toEqual([before.total, before.restaurants]);
  expect(after.members.map((m: any) => [m.name, m.subtotal])).toEqual([["groupHost", 343], ["Deleted account", 686]]);
  expect(JSON.stringify(after)).not.toContain("leaver");
});

it("needs the right password, and a wrong one doesn't log the person out", async () => {
  const u = await signup("wrongpw");
  expect((await call("DELETE", "/me", u.token, { password: "not-it" })).status).toBe(403);
  expect((await call("DELETE", "/me", u.token)).status).toBe(400);
  expect((await call("GET", "/me", u.token)).status).toBe(200);
});

it("waits for an order that is on its way", async () => {
  const u = await signup("hungry");
  const id = await order(u.token);
  const refused = await call("DELETE", "/me", u.token, { password: PASSWORD });
  expect([refused.status, refused.body.code]).toEqual([409, "ORDER_ACTIVE"]);
  expect((await call("GET", `/orders/${id}`, u.token)).status).toBe(200);
  await db.query("UPDATE orders SET placed_at = now() - interval '1 day' WHERE id = $1", [id]); // long since delivered
  expect((await call("DELETE", "/me", u.token, { password: PASSWORD })).status).toBe(200);
});

it("two clicks at once: one deletes, the other is refused, no server error", async () => {
  const u = await signup("doubleclick");
  const both = await Promise.all([1, 2].map(() => call("DELETE", "/me", u.token, { password: PASSWORD })));
  expect(both.map((r) => r.status)).toContain(200);
  for (const r of both) expect(r.status).toBeLessThan(500);
  expect(await rowsOf(u.id)).toEqual([]);
});

it("the shared demo account, test tokens and AI clients can't do it", async () => {
  const demo = (await call("POST", "/auth/login", undefined, DEMO_LOGIN)).body.token;
  expect((await call("DELETE", "/me", demo, { password: DEMO_LOGIN.password })).status).toBe(403);
  expect((await call("GET", "/me", demo)).status).toBe(200);
  const evalToken = (await call("POST", "/eval/token", undefined, { diet: "veg", allergens: [], city: "Pune", budget: 300 })).body.token;
  expect((await call("DELETE", "/me", evalToken, { password: "x" })).status).toBe(403);
  const u = await signup("assistant");
  const mcp = (await call("POST", "/me/mcp-token", u.token)).body.token;
  expect((await call("DELETE", "/me", mcp, { password: PASSWORD })).status).toBe(403);
  expect((await call("DELETE", "/me", undefined, { password: PASSWORD })).status).toBe(401);
});
