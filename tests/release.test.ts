// Release test findings: lost replies, repeated actions, stale state and dead dependencies.
// Each test is one way the app was found to break before it was fixed.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import net, { type AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../server/app.js";
import { createDb, isDbDown, type Db } from "../server/db/client.js";
import { addToCart, viewCart } from "../server/domain/cart.js";
import { cancelGroupOrder, createGroup, placeGroupOrder, previewGroupOrder, setGroupItem, viewGroup } from "../server/domain/groups.js";
import { cancelOrder, placeOrder as place, previewOrder } from "../server/domain/orders.js";
import { profileInputSchema } from "../server/domain/profile.js";
import { LlmTimeoutError, withStallTimeout } from "../server/agent/llm.js";
import { testDb, testUser } from "./helpers.js";

const store = (m = new Map<string, string>()) => ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
const bus = new EventTarget();
const db: Db = await testDb(); // before the stubs: PGlite takes a global `window` to mean a browser
vi.stubGlobal("localStorage", store());
vi.stubGlobal("sessionStorage", store());
vi.stubGlobal("window", bus);
const { NetworkError, placeOrder, setToken, UnsureError, watchLogin, api } = await import("../web/src/api.js");
const { CUT_OFF, forgetChat, loadTurns, saveTurns } = await import("../web/src/chatStore.js");

afterAll(() => db.close());
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error("expected it to fail"); }, (e) => e);

describe("repeated actions", () => {
  it("reusing a confirmation says which order it placed, and orders nothing new", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    const { confirmation_id } = await previewOrder(db, u);
    const order = await place(db, u, { confirmation_id });
    const err = await failure(place(db, u, { confirmation_id }));
    expect(err).toMatchObject({ code: "CONFIRMATION_USED", details: { order_ids: [order.order_id] } });
    expect((await db.query("SELECT 1 FROM orders WHERE user_id = $1", [u.id])).rows).toHaveLength(1);
  });

  it("cancelling twice says it is already cancelled, not that the kitchen has started", async () => {
    const u = await testUser(db, { diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" });
    const order = await place(db, u, { confirmation_id: (await previewOrder(db, u)).confirmation_id });
    await cancelOrder(db, u, order.order_id);
    expect(await failure(cancelOrder(db, u, order.order_id))).toMatchObject({ code: "CANNOT_CANCEL", message: expect.stringContaining("already cancelled") });
  });

  it("a group can still be cancelled when one of its orders already was", async () => {
    const host = await testUser(db, { diet: "nonveg" });
    const g = await createGroup(db, host);
    await setGroupItem(db, host, g.group_id, { dish_id: "D0001", quantity: 1 });
    await setGroupItem(db, host, g.group_id, { dish_id: "D0606", quantity: 1 });
    const placed = await placeGroupOrder(db, host, g.group_id, { confirmation_id: (await previewGroupOrder(db, host, g.group_id)).confirmation_id });
    await cancelOrder(db, host, placed.orders[0]!.order_id);
    expect((await cancelGroupOrder(db, host, g.group_id)).status).toBe("CANCELLED");
    expect((await viewGroup(db, host, g.group_id)).orders.every((o) => o.status === "CANCELLED")).toBe(true);
  });
});

describe("a lost 'order placed' reply (web client)", () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const run = (...replies: (Response | Error)[]) => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (url: string) => {
      calls.push(url);
      const r = replies.shift()!;
      if (r instanceof Error) throw r;
      return r;
    }) as never;
    return { calls, result: placeOrder({ confirmation_id: "cnf_1" }, [0, 0]) };
  };

  it("asks again with the same id and shows the order it became", async () => {
    const { calls, result } = run(new TypeError("Failed to fetch"), json(409, { error: "used", code: "CONFIRMATION_USED", details: { order_ids: ["ord_1"] } }), json(200, { order_id: "ord_1" }));
    expect((await result).order_id).toBe("ord_1");
    expect(calls).toEqual(["/api/orders", "/api/orders", "/api/orders/ord_1"]);
  });
  it("goes through on the second try when the first never arrived", async () => {
    expect((await run(new TypeError("offline"), json(201, { order_id: "ord_2" })).result).order_id).toBe("ord_2");
  });
  it("admits it doesn't know when every try fails", async () => {
    expect(await failure(run(new TypeError(), json(503, { error: "down" }), new TypeError()).result)).toBeInstanceOf(UnsureError);
  });
  it("a clear refusal is shown once, not retried", async () => {
    const { calls, result } = run(json(422, { error: "The cart changed", code: "CART_CHANGED" }));
    expect((await failure(result)).message).toBe("The cart changed");
    expect(calls).toHaveLength(1);
  });
  it("offline reads as a connection problem, not 'Failed to fetch'", async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError("Failed to fetch"); }) as never;
    expect(await failure(api("/api/cart"))).toBeInstanceOf(NetworkError);
  });
});

describe("stale state", () => {
  it("another tab logging in as someone else is noticed", () => {
    setToken("first");
    const changed = vi.fn();
    const stop = watchLogin(changed);
    bus.dispatchEvent(new Event("storage")); // some other key changed
    expect(changed).not.toHaveBeenCalled();
    setToken("second");
    bus.dispatchEvent(new Event("storage"));
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    bus.dispatchEvent(new Event("focus"));
    expect(changed).toHaveBeenCalledTimes(1);
    setToken(null);
  });

  it("a cart that no longer fits the profile, or whose restaurant closed, says so", async () => {
    const u = await testUser(db, { diet: "nonveg" });
    await addToCart(db, u, { dish_id: "D0002" }); // Chettinad Chicken
    expect((await viewCart(db, u)).warnings).toEqual([]);
    const cart = await viewCart(db, { ...u, diet: "veg" });
    expect(cart.warnings.join()).toMatch(/Chettinad Chicken is non-vegetarian.*Remove it/);
    await db.query("UPDATE restaurants SET is_open = false WHERE id = $1", [cart.restaurant!.id]);
    expect((await viewCart(db, u)).warnings.join()).toMatch(/closed right now/);
    await db.query("UPDATE restaurants SET is_open = true WHERE id = $1", [cart.restaurant!.id]);
  });
});

describe("interrupted chat", () => {
  it("survives a refresh, marks a half-finished reply as cut off, and is gone after log-out", () => {
    saveTurns("u1", [{ role: "user", text: "dosa" }, { role: "assistant", text: "Here", tools: [], done: false }]);
    expect(loadTurns("u1")[1]).toMatchObject({ text: "Here", done: true, error: CUT_OFF });
    expect(loadTurns("u2")).toEqual([]);
    forgetChat("u1");
    expect(loadTurns("u1")).toEqual([]);
  });
  it("damaged storage gives an empty chat, not a crash", () => {
    sessionStorage.setItem("genie_chat_u1", "{broken");
    expect(loadTurns("u1")).toEqual([]);
  });
});

describe("dead dependencies", () => {
  it("an AI that goes silent mid-reply is given up on", async () => {
    const stop = vi.fn();
    const seen: number[] = [];
    async function* stuck() { yield 1; await new Promise(() => {}); }
    const err = await failure((async () => { for await (const n of withStallTimeout(stuck(), 30, stop)) seen.push(n); })());
    expect(err).toBeInstanceOf(LlmTimeoutError);
    expect(seen).toEqual([1]);
    expect(stop).toHaveBeenCalled();
  });
  it("a normal stream passes through untouched", async () => {
    async function* fine() { yield 1; yield 2; }
    const seen: number[] = [];
    for await (const n of withStallTimeout(fine(), 1000)) seen.push(n);
    expect(seen).toEqual([1, 2]);
  });

  it.each([["refuses connections", false], ["accepts them but never answers", true]])("a database that %s gives a quick 503 with a clear message", async (_n, silent) => {
    vi.stubEnv("PG_CONNECT_TIMEOUT_MS", "300");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const hole = net.createServer(() => {}).listen(0);
    const port = silent ? (hole.address() as AddressInfo).port : 1;
    const dead = createDb(`postgres://u:p@127.0.0.1:${port}/x`);
    const server: Server = createApp(dead).listen(0);
    const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/me`, { headers: { authorization: "Bearer any" } });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect((await res.json()).error).toMatch(/try again/i);
    server.close();
    hole.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  it("tells an outage from a bad query", () => {
    expect(isDbDown({ code: "57P01" })).toBe(true);
    expect(isDbDown(new Error("Connection terminated unexpectedly"))).toBe(true);
    expect(isDbDown({ code: "42601", message: "syntax error" })).toBe(false);
    expect(isDbDown(null)).toBe(false);
  });
});

it.each(["__proto__", "constructor", "toString"])("a city called %s is refused, not a crash", (city) => {
  expect(profileInputSchema.safeParse({ diet: "veg", city }).success).toBe(false);
  expect(profileInputSchema.parse({ diet: "veg", city: "Pune", allergens: [city] }).allergens.every((a) => typeof a === "string")).toBe(true);
});
