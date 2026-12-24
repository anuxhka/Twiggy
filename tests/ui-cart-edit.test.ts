// The plus, minus and bin beside cart items: quick taps all count, one request at a time.
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  useRef: (v: unknown) => ({ current: v }),
  useState: (v: unknown) => { const cell = { v }; states.push(cell); return [v, (n: unknown) => { cell.v = n; }]; },
}));
const states: { v: unknown }[] = [];
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const { useCartEditor, withPending } = await import("../web/src/cartEditor.js");

const item = (dish_id: string, quantity: number, unit_price = 100) => ({ dish_id, name: dish_id, unit_price, quantity, line_total: unit_price * quantity, veg_type: "veg", spice_level: 0, allergens: [] });
const cart = (...items: ReturnType<typeof item>[]) => ({ restaurant: { id: "R1", name: "R", is_open: true }, items, item_count: 0, total: 0, eta_minutes: 30, budget: 500, warnings: [] });
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
/** Until every change is answered: nothing pending, no request open, and (on a failure) the cart fetched again. */
const settle = (requests: number) => vi.waitFor(() => {
  expect(sent.length).toBeGreaterThanOrEqual(requests);
  expect(waiting).toBe(0);
  expect(states[0]!.v).toEqual({});
}, { timeout: 3000, interval: 5 });

let sent: { url: string; quantity?: number }[];
let waiting = 0, mostAtOnce = 0;
const server = (answer: (url: string, quantity?: number) => Response | Error) => {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const quantity = init.body ? JSON.parse(String(init.body)).quantity : undefined;
    sent.push({ url, quantity });
    mostAtOnce = Math.max(mostAtOnce, ++waiting);
    await new Promise((r) => setTimeout(r, 3));
    waiting--;
    const a = answer(url, quantity);
    if (a instanceof Error) throw a;
    return a;
  });
};
beforeEach(() => { sent = []; states.length = 0; waiting = mostAtOnce = 0; });

it("shows a tap at once: new line total, total and count; 0 takes the dish out", () => {
  const c = withPending(cart(item("A", 1), item("B", 2, 50)), { A: 3 });
  expect([c.total, c.item_count, c.items[0]!.line_total]).toEqual([400, 5, 300]);
  expect(withPending(cart(item("A", 1), item("B", 2, 50)), { A: 0 }).items.map((i) => i.dish_id)).toEqual(["B"]);
});

it("three quick taps end on the last quantity, never two requests at once", async () => {
  server((_u, q) => reply(200, cart(item("A", q!))));
  const got: number[] = [];
  const edit = useCartEditor((c) => got.push(c.items[0]!.quantity));
  edit.setQty("A", 2); edit.setQty("A", 3); edit.setQty("A", 4);
  await settle(2);
  expect(sent.at(-1)!.quantity).toBe(4);
  expect(got.at(-1)).toBe(4);
  expect(mostAtOnce).toBe(1);
  expect(states[0]!.v).toEqual({}); // nothing left unsaved
});

it("changes to two dishes are both saved", async () => {
  server((_u, q) => reply(200, cart(item("A", q || 1))));
  const edit = useCartEditor(() => {});
  edit.setQty("A", 2); edit.setQty("B", 0);
  await settle(2);
  expect(sent.map((s) => [s.url, s.quantity])).toEqual([["/api/cart/items/A", 2], ["/api/cart/items/B", 0]]);
});

it("offline: says so and goes back to the saved cart", async () => {
  server((url) => (url === "/api/cart" ? reply(200, cart(item("A", 1))) : new TypeError("Failed to fetch")));
  const got: number[] = [];
  useCartEditor((c) => got.push(c.items[0]!.quantity)).setQty("A", 5);
  await settle(2);
  expect(states[1]!.v).toMatch(/Can't reach Twiggy/);
  expect(states[0]!.v).toEqual({});
  await vi.waitFor(() => expect(got).toEqual([1]));
});

it("a dish already taken out elsewhere is explained, not shown as an id", async () => {
  server((url) => (url === "/api/cart" ? reply(200, cart()) : reply(404, { error: "A is not in your cart", code: "NOT_FOUND" })));
  useCartEditor(() => {}).setQty("A", 2);
  await settle(2);
  expect(states[1]!.v).toBe("That dish was no longer in your cart.");
});
