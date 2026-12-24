// Pure helpers behind the chat dish cards and the one-tap reorder card.
// The web files are loaded by a computed path so the server's tsc (NodeNext) does
// not type-check browser code; vitest imports them fine at runtime.
import { describe, expect, it } from "vitest";

interface DishCardData { id: string; name: string; price: number; veg_type: string; eta_minutes: number; restaurant: { id: string; name: string } }
type Tool = { name: string; ok?: boolean; data?: unknown };
const web = (p: string) => new URL(`../web/src/components/${p}`, import.meta.url).href;
const { dishesFromTools } = (await import(/* @vite-ignore */ web("DishCards.tsx"))) as { dishesFromTools: (t: Tool[], max?: number) => DishCardData[] };
const { pickReorder, rebuildCart } = (await import(/* @vite-ignore */ web("ReorderCard.tsx"))) as {
  pickReorder: (o: any[]) => any;
  rebuildCart: (call: (path: string, init?: any) => Promise<any>, wanted: any[], onCart: (c: any) => void) => Promise<any>;
};

const dish = (id: string, extra: object = {}) => ({ id, name: `Dish ${id}`, price: 100, veg_type: "veg", eta_minutes: 30, rating: 4, ...extra });
const rest = (id: string, extra: object = {}) => ({ id, name: `Restaurant ${id}`, is_open: true, ...extra });

describe("dishesFromTools", () => {
  it("interleaves search results across restaurants, up to 4, skipping closed ones", () => {
    const tools: Tool[] = [{
      name: "search_restaurants", ok: true,
      data: { results: [
        { restaurant: rest("R1"), top_dishes: [dish("A1"), dish("A2"), dish("A3")] },
        { restaurant: rest("R2", { is_open: false }), top_dishes: [dish("C1")] },
        { restaurant: rest("R3"), top_dishes: [dish("B1"), dish("B2")] },
      ] },
    }];
    const out = dishesFromTools(tools);
    expect(out.map((d) => d.id)).toEqual(["A1", "B1", "A2", "B2"]);
    expect(out[1]!.restaurant).toEqual({ id: "R3", name: "Restaurant R3" });
  });

  it("uses the last successful dish tool, and a menu's allowed dishes by rating", () => {
    const tools: Tool[] = [
      { name: "search_restaurants", ok: true, data: { results: [{ restaurant: rest("R1"), top_dishes: [dish("A1")] }] } },
      { name: "get_menu", ok: true, data: { restaurant: rest("R9"), accepting_orders: true, dishes: [dish("M1", { rating: 3 }), dish("M2", { rating: 4.8, allowed_for_you: false }), dish("M3", { rating: 4.5 })] } },
      { name: "get_menu", ok: false, data: undefined },
    ];
    expect(dishesFromTools(tools).map((d) => d.id)).toEqual(["M3", "M1"]);
  });

  it("returns nothing for a closed menu, missing data or malformed rows", () => {
    expect(dishesFromTools([{ name: "get_menu", ok: true, data: { restaurant: rest("R1"), accepting_orders: false, dishes: [dish("M1")] } }])).toEqual([]);
    expect(dishesFromTools([{ name: "view_cart", ok: true, data: {} }])).toEqual([]);
    expect(dishesFromTools([{ name: "search_restaurants", ok: true, data: { results: [{ restaurant: rest("R1"), top_dishes: [{ id: 5 }, null] }] } }])).toEqual([]);
  });
});

describe("pickReorder", () => {
  const order = (id: string, status: string, items = [{ dish_id: "D1", name: "x", quantity: 1, unit_price: 1 }]) => ({ order_id: id, status, items });
  it("prefers the newest delivered order and never picks a cancelled one", () => {
    expect(pickReorder([order("o3", "CANCELLED"), order("o2", "PREPARING"), order("o1", "DELIVERED")]).order_id).toBe("o1");
    expect(pickReorder([order("o3", "CANCELLED"), order("o2", "PREPARING")]).order_id).toBe("o2");
    expect(pickReorder([order("o3", "CANCELLED")])).toBeNull();
    expect(pickReorder([order("o1", "DELIVERED", [])])).toBeNull();
  });
});

describe("pickReorder and group orders", () => {
  it("never offers one restaurant's part of a group order: it holds friends' dishes", () => {
    const o = (order_id: string, group_id: string | null) => ({ order_id, status: "DELIVERED", items: [{ dish_id: "d", name: "x", quantity: 1, unit_price: 1 }], group_id });
    expect(pickReorder([o("g1", "grp_1"), o("mine", null)]).order_id).toBe("mine");
    expect(pickReorder([o("g1", "grp_1")])).toBeNull();
  });
});

describe("rebuildCart (Order again)", () => {
  const line = (dish_id: string, quantity = 1) => ({ dish_id, quantity, name: `Dish ${dish_id}` });
  /** A fake server: a cart that refuses the dishes in `refuse`, and can fail the preview. */
  function server(start: ReturnType<typeof line>[], refuse: string[] = [], previewFails = false) {
    let cart = [...start];
    const calls: string[] = [];
    const call = async (path: string, init: any = {}) => {
      const method = init.method ?? (init.body ? "POST" : "GET");
      calls.push(`${method} ${path}${init.body ? ` ${init.body.dish_id}${init.body.replace_cart ? " (new cart)" : ""}` : ""}`);
      if (path === "/api/cart" && method === "GET") return { items: cart };
      if (path === "/api/cart" && method === "DELETE") return { items: (cart = []) };
      if (path === "/api/cart/items") {
        if (refuse.includes(init.body.dish_id)) throw new Error("contains peanut");
        cart = [...(init.body.replace_cart ? [] : cart), line(init.body.dish_id, init.body.quantity)];
        return { items: cart };
      }
      if (path === "/api/orders/preview") {
        if (previewFails) throw new Error("Twiggy can't reach its database right now.");
        return { confirmation_id: "cnf_1" };
      }
      throw new Error(`unexpected ${path}`);
    };
    return { call, calls, cart: () => cart.map((i) => i.dish_id) };
  }

  it("builds the cart and returns its preview", async () => {
    const s = server([line("OLD")]);
    expect(await rebuildCart(s.call, [line("A", 2), line("B")], () => {})).toEqual({ confirmation_id: "cnf_1" });
    expect(s.cart()).toEqual(["A", "B"]);
  });
  it("a refused first dish leaves the cart untouched", async () => {
    const s = server([line("OLD")], ["A"]);
    await expect(rebuildCart(s.call, [line("A"), line("B")], () => {})).rejects.toThrow("Dish A: contains peanut");
    expect(s.cart()).toEqual(["OLD"]);
    expect(s.calls).toEqual(["GET /api/cart", "POST /api/cart/items A (new cart)"]);
  });
  it("a later refused dish puts the earlier cart back", async () => {
    const s = server([line("OLD1"), line("OLD2")], ["B"]);
    await expect(rebuildCart(s.call, [line("A"), line("B")], () => {})).rejects.toThrow(/^Dish B: contains peanut$/);
    expect(s.cart()).toEqual(["OLD1", "OLD2"]);
  });
  it("so does a preview that fails after every dish went in", async () => {
    const s = server([line("OLD")], [], true);
    await expect(rebuildCart(s.call, [line("A")], () => {})).rejects.toThrow("can't reach its database");
    expect(s.cart()).toEqual(["OLD"]);
  });
  it("an empty cart before means an empty cart after a failure", async () => {
    const s = server([], ["B"]);
    await expect(rebuildCart(s.call, [line("A"), line("B")], () => {})).rejects.toThrow("Dish B");
    expect(s.cart()).toEqual([]);
    expect(s.calls.at(-1)).toBe("DELETE /api/cart");
  });
  it("says so when the earlier cart can't be put back", async () => {
    const s = server([line("OLD")], ["B", "OLD"]);
    await expect(rebuildCart(s.call, [line("A"), line("B")], () => {})).rejects.toThrow("Your earlier cart couldn't be put back");
  });
});

describe("the second yes above ₹2,000", () => {
  it("a double-click is one decision: the second click doesn't answer the question", async () => {
    const { answersSecondAsk, SECOND_YES_AFTER_MS } = (await import(/* @vite-ignore */ new URL("../web/src/secondYes.ts", import.meta.url).href)) as { answersSecondAsk: (askedAt: number, now?: number) => boolean; SECOND_YES_AFTER_MS: number };
    expect(answersSecondAsk(1000, 1000 + 250)).toBe(false); // a double-click's second click
    expect(answersSecondAsk(1000, 1000 + SECOND_YES_AFTER_MS)).toBe(true);
    expect(answersSecondAsk(1000, 1000 + 5000)).toBe(true);
  });
});
