// Web client regressions (web/src): the SSE reader and api() helper, ChatScreen's preview
// buttons / stream errors / new-chat abort / accessibility, and the a11y of the profile chips
// and cart veg dots. No DOM: React's hooks are replaced by a tiny single-render harness, so
// components are plain functions whose element trees can be inspected and whose handlers
// can be called directly with a mocked fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => {
  const h = {
    slots: [] as any[],
    idx: 0,
    effects: [] as { fn: () => any; cleanup?: any }[],
    firstRender: true,
    reset() {
      h.slots = [];
      h.idx = 0;
      h.effects = [];
      h.firstRender = true;
    },
    render<P>(C: (p: P) => any, props: P) {
      h.idx = 0;
      const out = C(props);
      h.firstRender = false;
      return out;
    },
    runEffects() {
      for (const e of h.effects) e.cleanup = e.fn();
    },
    cleanup() {
      for (const e of h.effects) if (typeof e.cleanup === "function") e.cleanup();
      h.effects = [];
    },
  };
  return h;
});

vi.mock("react", async (importOriginal) => {
  const R: any = await importOriginal();
  const useState = (init: any) => {
    const i = H.idx++;
    if (!(i in H.slots)) H.slots[i] = typeof init === "function" ? init() : init;
    return [H.slots[i], (v: any) => (H.slots[i] = typeof v === "function" ? v(H.slots[i]) : v)];
  };
  const useEffect = (fn: () => any) => {
    H.idx++;
    if (H.firstRender) H.effects.push({ fn });
  };
  const useRef = (init: any) => {
    const i = H.idx++;
    if (!(i in H.slots)) H.slots[i] = { current: init };
    return H.slots[i];
  };
  const useCallback = (fn: any) => (H.idx++, fn);
  const hooks = { useState, useEffect, useRef, useCallback };
  return { ...R, ...hooks, default: { ...R, ...hooks } };
});

// ---- browser globals ----
const ls = new Map<string, string>();
const ss = new Map<string, string>();
const mkStorage = (m: Map<string, string>) => ({
  getItem: (k: string) => m.get(k) ?? null,
  setItem: (k: string, v: string) => void m.set(k, v),
  removeItem: (k: string) => void m.delete(k),
});
const bus = new EventTarget();
Object.assign(globalThis as any, {
  localStorage: mkStorage(ls),
  sessionStorage: mkStorage(ss),
  window: globalThis,
  addEventListener: bus.addEventListener.bind(bus),
  removeEventListener: bus.removeEventListener.bind(bus),
  dispatchEvent: bus.dispatchEvent.bind(bus),
});

// web/src is browser code with its own tsconfig (checked by `tsc -p web`); the root tsconfig
// doesn't type-check it, so load it by URL and treat the modules as untyped here.
const web = (p: string): Promise<any> => import(/* @vite-ignore */ new URL(`../web/src/${p}`, import.meta.url).href);
const { streamSse, api, ApiError, UNAUTHORIZED_EVENT } = await web("api.ts");
const { ChatScreen, knownAbout, weatherLine, previewAnswered, orderSource, MAX_MESSAGE_LENGTH } = await web("components/ChatScreen.tsx");
const { CUT_OFF } = await web("chatStore.ts");
const { ProfileFields } = await web("components/ProfileFields.tsx");
const { CartPanel } = await web("components/CartPanel.tsx");

/** Walk a React element tree (nested components are left unrendered, as elements). */
function find(node: any, pred: (el: any) => boolean, out: any[] = []): any[] {
  if (node == null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const n of node) find(n, pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  find(node.props?.children, pred, out);
  return out;
}
const text = (node: any): string =>
  node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : Array.isArray(node) ? node.map(text).join("") : text(node.props?.children);

const enc = new TextEncoder();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function sseResponse(chunks: string[]) {
  return new Response(new ReadableStream<Uint8Array>({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } }), { status: 200 });
}
async function collect(chunks: string[]) {
  globalThis.fetch = vi.fn(async () => sseResponse(chunks)) as any;
  const got: [string, any][] = [];
  await streamSse("/x", {}, (e: string, d: unknown) => got.push([e, d]));
  return got;
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  H.reset();
  ls.clear();
  ss.clear();
});
afterEach(() => {
  H.cleanup();
  globalThis.fetch = realFetch;
});

// ---------------------------------------------------------------- api.ts
describe("streamSse framing", () => {
  it("CRLF line endings", async () => {
    expect(await collect(['event: status\r\ndata: {"a":1}\r\n\r\n', 'data: {"a":2}\r\n\r\n'])).toEqual([["status", { a: 1 }], ["message", { a: 2 }]]);
  });
  it("bare CR line endings", async () => {
    expect(await collect(['data: {"a":1}\r\r', 'data: {"a":2}\r\r'])).toEqual([["message", { a: 1 }], ["message", { a: 2 }]]);
  });
  it("CRLF split between the \\r and the \\n across chunks", async () => {
    expect(await collect(['data: {"a":1}\r', "\n\r", "\n", 'data: {"a":2}\n\n'])).toEqual([["message", { a: 1 }], ["message", { a: 2 }]]);
  });
  it("LF framing, comments, split JSON and a leading BOM still work", async () => {
    expect(await collect(['\uFEFF: keep-alive\n\nevent: status\ndata: {"a"', ':1}\n\ndata:{"b":2}\n\n'])).toEqual([["status", { a: 1 }], ["message", { b: 2 }]]);
  });
  it("a non-JSON data line is skipped and the stream carries on", async () => {
    expect(await collect(["data: [DONE]\n\n", 'data: {"a":1}\n\n'])).toEqual([["message", { a: 1 }]]);
  });
});

describe("streamSse errors", () => {
  it("a 429 JSON body becomes an ApiError with the server's message", async () => {
    globalThis.fetch = vi.fn(async () => json({ error: "Too many messages to Genie. Wait a minute and try again." }, 429)) as any;
    const err = await streamSse("/api/chat", { body: { message: "hi" } }, () => {}).catch((e: any) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(429);
    expect(err.message).toBe("Too many messages to Genie. Wait a minute and try again.");
  });
  it("a 400 keeps the validation issue text", async () => {
    globalThis.fetch = vi.fn(async () => json({ error: "Invalid input", issues: [{ path: "message", message: "Too long" }] }, 400)) as any;
    const err = await streamSse("/api/chat", { body: { message: "x" } }, () => {}).catch((e: any) => e);
    expect(err.message).toBe("message: Too long");
  });
  it("releases the reader when onEvent throws", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode('data: {"a":1}\n\n')); }, // never closes: a live stream
      cancel() { cancelled = true; },
    });
    globalThis.fetch = vi.fn(async () => new Response(body, { status: 200 })) as any;
    const err = await streamSse("/x", {}, () => { throw new Error("boom"); }).catch((e: any) => e);
    expect(err.message).toBe("boom");
    await new Promise((r) => setTimeout(r, 20));
    expect(cancelled).toBe(true);
  });
});

describe("api()", () => {
  it("a JSON null error body gives an ApiError, not a TypeError", async () => {
    globalThis.fetch = vi.fn(async () => new Response("null", { status: 500 })) as any;
    const err = await api("/x").catch((e: any) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("Request failed (500)");
  });
  it("a JSON null success body resolves to {}", async () => {
    globalThis.fetch = vi.fn(async () => new Response("null", { status: 200 })) as any;
    await expect(api("/x")).resolves.toEqual({});
  });
  it("204 No Content resolves", async () => {
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 204 })) as any;
    await expect(api("/x", { method: "DELETE" })).resolves.toEqual({});
  });
});

describe("401 while signed in fires twiggy:unauthorized", () => {
  const listen = () => {
    const seen = vi.fn();
    window.addEventListener(UNAUTHORIZED_EVENT, seen);
    return { seen, stop: () => window.removeEventListener(UNAUTHORIZED_EVENT, seen) };
  };
  it("from api() and streamSse when a token is stored", async () => {
    ls.set("twiggy_token", "tok");
    const { seen, stop } = listen();
    globalThis.fetch = vi.fn(async () => json({ error: "Missing or invalid bearer token" }, 401)) as any;
    await expect(api("/api/cart")).rejects.toMatchObject({ status: 401 });
    await expect(streamSse("/api/chat", { body: { message: "hi" } }, () => {})).rejects.toMatchObject({ status: 401 });
    stop();
    expect(seen).toHaveBeenCalledTimes(2);
  });
  it("not when signed out (a failed login is just an error)", async () => {
    const { seen, stop } = listen();
    globalThis.fetch = vi.fn(async () => json({ error: "Wrong email or password" }, 401)) as any;
    await expect(api("/api/auth/login", { body: {} })).rejects.toThrow("Wrong email or password");
    stop();
    expect(seen).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- ChatScreen
const user = { id: "u1", name: "Me Person", diet: "veg", allergens: [], budget: 500, city: "Bengaluru", address: { line: "x", locality: "y", lat: 0, lng: 0 }, isEval: false } as any;
const preview = { confirmation_id: "c1", restaurant: { id: "r1", name: "R" }, items: [], total: 300, eta_minutes: 30, deliver_to: "x", high_value: false, over_budget: false, budget: 500, expires_at: "" };
const order = { order_id: "ORD-1", status: "PLACED", restaurant: { id: "r1", name: "R" }, items: [], total: 300, deliver_to: "x", eta_minutes: 30, minutes_remaining: 30, estimated_delivery_at: null, timeline: [], can_cancel: true };
const tool = (name: string) => ({ id: name, name, args: {}, ok: true });

/** Render ChatScreen with the given turns (state slot 0) and optional busy flag (slot 2). */
function renderChat(turns?: any[], busy?: boolean) {
  H.render(ChatScreen, { user });
  if (turns) H.slots[0] = turns;
  if (busy !== undefined) H.slots[2] = busy;
  return H.render(ChatScreen, { user });
}
const previewDisabled = (turns: any[]) => find(renderChat(turns), (e) => e.type?.name === "PreviewCard").map((c) => c.props.disabled);

describe("ChatScreen preview Yes/No", () => {
  it("is live on the newest finished preview", () => {
    expect(previewDisabled([{ role: "user", text: "biryani" }, { role: "assistant", text: "Preview", tools: [], preview, done: true }])).toEqual([false]);
  });
  it("is disabled once the user said no", () => {
    expect(previewDisabled([
      { role: "user", text: "biryani" },
      { role: "assistant", text: "Preview", tools: [], preview, done: true },
      { role: "user", text: "no" },
      { role: "assistant", text: "OK, I won't place it.", tools: [], done: true },
    ])).toEqual([true]);
  });
  it("is disabled once the user asked something else", () => {
    expect(previewDisabled([
      { role: "user", text: "biryani" },
      { role: "assistant", text: "Preview", tools: [], preview, done: true },
      { role: "user", text: "is it spicy?" },
    ])).toEqual([true]);
  });
  it("only a placed order answers a preview: track/cancel order events do not", () => {
    const base = [{ role: "assistant", text: "Preview", tools: [], preview, done: true }] as any[];
    expect(previewAnswered([...base, { role: "assistant", text: "", tools: [tool("track_order")], order, orderFrom: "track_order", done: true }] as any, 0)).toBe(false);
    expect(previewAnswered([...base, { role: "assistant", text: "", tools: [tool("cancel_order")], order, orderFrom: "cancel_order", done: true }] as any, 0)).toBe(false);
    expect(previewAnswered([...base, { role: "assistant", text: "", tools: [tool("place_order")], order, orderFrom: "place_order", done: true }] as any, 0)).toBe(true);
    // Release test (24 Dec): offline, it said "try again" but the Yes button was dead.
    const yes = { role: "user", text: "yes" };
    const failed = (error: string, more = {}) => [...base, yes, { role: "assistant", text: "", tools: [], done: true, error, ...more }] as any;
    expect(previewAnswered(failed("Can't reach Twiggy. Check your connection and try again."), 0)).toBe(false);
    expect(previewAnswered(failed(CUT_OFF), 0)).toBe(true); // may have ordered
    expect(previewAnswered(failed("Genie hit a problem. Please try again.", { tools: [tool("place_order")] }), 0)).toBe(true);
    expect(previewAnswered([...base, yes, { role: "assistant", text: "", tools: [], done: false }] as any, 0)).toBe(true); // still replying
  });
  it("orderSource names the order tool behind an `order` event", () => {
    expect(orderSource([tool("search_restaurants"), tool("track_order")] as any)).toBe("track_order");
    expect(orderSource([tool("view_cart"), tool("place_order")] as any)).toBe("place_order");
    expect(orderSource([tool("view_cart")] as any)).toBeUndefined();
  });
});

describe("ChatScreen streaming", () => {
  it("a 429 shows the server's message, not 'Stream failed (429)'", async () => {
    globalThis.fetch = vi.fn(async (u: string) => (u === "/api/chat" ? json({ error: "Too many messages to Genie. Wait a minute and try again." }, 429) : json({}))) as any;
    H.render(ChatScreen, { user });
    H.slots[1] = "hello"; // the input's text
    find(H.render(ChatScreen, { user }), (e) => e.type === "form")[0].props.onSubmit({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    expect(H.slots[0].at(-1).error).toBe("Too many messages to Genie. Wait a minute and try again.");
    expect(H.slots[2]).toBe(false); // busy cleared
  });

  it("announces the finished reply once in a polite live region", async () => {
    globalThis.fetch = vi.fn(async (u: string) =>
      u === "/api/chat"
        ? sseResponse(['data: {"type":"session","id":"s1"}\n\n', 'data: {"type":"text","delta":"Hello "}\n\n', 'data: {"type":"text","delta":"there"}\n\n', 'data: {"type":"done","metrics":{"toolCalls":0,"latencyMs":5}}\n\n'])
        : json({}),
    ) as any;
    H.render(ChatScreen, { user });
    H.slots[1] = "hi";
    find(H.render(ChatScreen, { user }), (e) => e.type === "form")[0].props.onSubmit({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    const live = find(H.render(ChatScreen, { user }), (e) => e.props?.["aria-live"] === "polite");
    expect(live).toHaveLength(1);
    expect(live[0].props.className).toContain("sr-only");
    expect(text(live[0])).toBe("Genie: Hello there");
    expect(ss.get("genie_session_u1")).toBe("s1");
  });

  it("an aborted stream (unmount / new chat) can't restore its session or touch the new chat", async () => {
    let push!: (s: string) => void;
    globalThis.fetch = vi.fn(async (u: string) => {
      if (u !== "/api/chat") return json({});
      return new Response(new ReadableStream<Uint8Array>({ start(c) { push = (s) => c.enqueue(enc.encode(s)); } }), { status: 200 });
    }) as any;
    H.render(ChatScreen, { user });
    H.runEffects();
    H.slots[1] = "hi";
    const sending = find(H.render(ChatScreen, { user }), (e) => e.type === "form")[0].props.onSubmit({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 10));
    // While streaming, "New chat" is disabled...
    const plus = find(H.render(ChatScreen, { user }), (e) => e.type === "button" && e.props["aria-label"] === "New chat")[0];
    expect(plus.props.disabled).toBe(true);
    // ...and if the chat goes away anyway (here: its handler / unmount), the stream is aborted.
    plus.props.onClick();
    expect(H.slots[0]).toEqual([]);
    push('data: {"type":"session","id":"old"}\n\n');
    push('data: {"type":"text","delta":"late"}\n\n');
    await new Promise((r) => setTimeout(r, 20));
    expect(ss.get("genie_session_u1")).toBeUndefined();
    expect(H.slots[0]).toEqual([]);
    H.cleanup(); // unmount aborts too (no throw on an already-aborted controller)
    void sending;
  });

  it("input, voice toggle and New chat have the right attributes", () => {
    const out = renderChat();
    const input = find(out, (e) => e.type === "input" && e.props["aria-label"] === "Message Genie")[0];
    expect(input.props.maxLength).toBe(MAX_MESSAGE_LENGTH);
    expect(MAX_MESSAGE_LENGTH).toBe(2000);
    const voice = find(out, (e) => e.type === "button" && e.props["aria-label"] === "Read replies aloud")[0];
    expect(voice.props["aria-pressed"]).toBe(false);
    const plus = find(out, (e) => e.type === "button" && e.props["aria-label"] === "New chat")[0];
    expect(plus.props.disabled).toBe(false);
    const busy = renderChat(undefined, true);
    expect(find(busy, (e) => e.type === "button" && e.props["aria-label"] === "New chat")[0].props.disabled).toBe(true);
  });

  it("tool trace icons carry visually-hidden status text", () => {
    const out = renderChat([
      { role: "user", text: "x" },
      {
        role: "assistant", text: "y", done: true, tools: [
          { id: "1", name: "a", args: {}, ok: true },
          { id: "2", name: "b", args: {}, ok: false, blockedBy: "allergen" },
          { id: "3", name: "c", args: {}, ok: false },
        ],
      },
    ]);
    const trace = find(out, (e) => e.type?.name === "ToolTrace")[0];
    const hidden = find(trace.type(trace.props), (e) => e.props?.className === "sr-only").map(text);
    expect(hidden).toEqual(["succeeded:", "blocked by safety check:", "failed:"]);
  });

  it("tool calls are visible once per reply, with their names and the time", () => {
    const out = renderChat([
      { role: "user", text: "x" },
      { role: "assistant", text: "y", done: true, metrics: { toolCalls: 2, latencyMs: 1500 }, tools: [{ id: "1", name: "search_restaurants", args: {}, ok: true }, { id: "2", name: "add_to_cart", args: {}, ok: true }] },
    ]);
    expect(find(out, (e) => e.type === "p" && text(e).includes("tool call"))).toHaveLength(0); // no second line under the reply
    const trace = find(out, (e) => e.type?.name === "ToolTrace")[0];
    const summary = find(trace.type(trace.props), (e) => e.type === "summary")[0];
    expect(text(summary)).toContain("2 tool calls in 1.5s: search_restaurants, add_to_cart");
    expect(summary.props.className).toContain("text-stone-500"); // AA contrast
  });
});

// ---------------------------------------------------------------- profile chips, veg dots
describe("ProfileFields chips", () => {
  const meta = { cities: { Bengaluru: [{ name: "Indiranagar" }] }, allergens: ["peanut", "gluten"], diets: ["veg", "nonveg"] } as any;
  const draft = { name: "x", diet: "veg", allergens: ["peanut"], budget: 500, city: "Bengaluru", locality: "", address_line: "" };
  const out = ProfileFields({ meta, draft, onChange: () => {} });
  const chips = find(out, (e) => e.type === "label" && find(e.props.children, (c) => c.type === "input" && c.props.className === "sr-only").length > 0);

  it("show keyboard focus on the chip around the hidden input", () => {
    expect(chips).toHaveLength(2);
    for (const c of chips) expect(c.props.className).toContain("has-[:focus-visible]:ring-2");
  });
  it("mark the selected state with a check icon, not colour alone", () => {
    // The check is an <svg> icon component (Icons.tsx), so look for a non-DOM element child.
    const marked = chips.map((c) => find(c.props.children, (e) => typeof e.type === "function").length > 0);
    expect(marked).toEqual([true, false]); // peanut, gluten
  });
  it("diet is one dropdown: only diets the server knows, saved as its own value", () => {
    let saved: any;
    const form = ProfileFields({ meta, draft, onChange: (d: unknown) => { saved = d; } });
    const select = find(form, (e) => typeof e.type === "function" && e.props.value === "veg")[0];
    expect(find(select.props.children, (e) => e.type === "option").map((o) => [o.props.value, text(o)])).toEqual([
      ["veg", "Vegetarian"], ["nonveg", "Non-vegetarian"],
    ]);
    select.props.onChange({ target: { value: "nonveg" } });
    expect(saved).toMatchObject({ diet: "nonveg", allergens: ["peanut"] }); // allergies stay on
  });
  it("the weather line fits the time of day in India", () => {
    const at = (utc: string, summary = "clear sky") => weatherLine({ summary, place: "Indiranagar, Bengaluru", mood: "", temperatureC: 25 }, new Date(`2026-12-23T${utc}Z`)).text;
    expect(at("06:30:00")).toBe("It's a clear day in Indiranagar"); // 12:00 IST
    expect(at("12:30:00")).toBe("It's a clear evening in Indiranagar"); // 18:00
    expect(at("15:25:00")).toBe("It's a clear night in Indiranagar"); // 20:55
    expect(at("20:00:00")).toBe("It's a clear night in Indiranagar"); // 01:30
    expect(at("15:25:00", "partly cloudy")).toBe("It's partly cloudy in Indiranagar");
  });
  it("the greeting says what Genie will stick to", () => {
    expect(knownAbout({ diet: "nonveg", allergens: [] })).toBe("I know you're fine with non-veg.");
    expect(knownAbout({ diet: "nonveg", allergens: ["tree_nut"] })).toContain("fine with non-veg and avoid tree nut");
    expect(knownAbout({ diet: "jain", allergens: ["peanut"] })).toContain("you're Jain and avoid peanut");
  });
  it("form controls use the stronger control border (3:1)", () => {
    const boxes = find(out, (e) => e.type === "input" && e.props.type === "number");
    expect(boxes).toHaveLength(1);
    for (const s of boxes) expect(s.props.className).toContain("border-control");
  });
});

describe("veg dot", () => {
  it("is announced in the cart panel", () => {
    const cart = { restaurant: { id: "r", name: "R", is_open: true }, items: [
      { dish_id: "d1", name: "Dosa", unit_price: 100, quantity: 1, line_total: 100, veg_type: "veg", spice_level: 1, allergens: [] },
      { dish_id: "d2", name: "Omelette", unit_price: 100, quantity: 1, line_total: 100, veg_type: "egg", spice_level: 1, allergens: [] },
      { dish_id: "d3", name: "Kebab", unit_price: 100, quantity: 1, line_total: 100, veg_type: "nonveg", spice_level: 1, allergens: [] },
    ], item_count: 3, total: 300, eta_minutes: 30, budget: 500, warnings: [] } as any;
    const dots = find(CartPanel({ cart }), (e) => e.props?.role === "img");
    expect(dots.map((d) => d.props["aria-label"])).toEqual(["Vegetarian", "Contains egg", "Non-vegetarian"]);
  });
});

describe("reading replies aloud", () => {
  const v = (name: string, lang: string) => ({ name, lang });
  const windows = [v("Microsoft David", "en-US"), v("Microsoft Ravi - English (India)", "en-IN"), v("Microsoft Heera - English (India)", "en-IN")];
  it("speaks with Heera on Windows, and with the best Hindi voice where there is no Heera", async () => {
    const { pickVoice } = await import("../web/src/voice.js");
    const google = v("Google हिन्दी", "hi-IN");
    expect(pickVoice([...windows, google, v("Microsoft स्वरा Online (Natural)", "hi-IN")])?.name).toContain("Heera"); // not Ravi, who is listed first
    expect(pickVoice([v("Samantha", "en-US"), v("Rishi", "en-IN"), google])).toBe(google); // Chrome on a Mac
    expect(pickVoice([v("hi-in-x-hia-local", "hi_IN")])?.lang).toBe("hi_IN"); // Android
    expect(pickVoice([v("Samantha", "en-US")])).toBeUndefined();
  });
  it("says prices, quantities and the question the way a person would", async () => {
    const { spokenText } = await import("../web/src/voice.js");
    expect(spokenText("- 2x **Masala Dosa** – ₹1,272\n- **ETA:** ~22 minutes\n\nShall I place this order? (yes/no)")).toBe("2 Masala Dosa, 1,272 rupees\nArriving in about 22 minutes\n\nShall I place this order? Yes or no?");
    expect(spokenText("10 × Kadai Paneer 🍛")).toBe("10 Kadai Paneer");
  });
  it("leaves out order numbers and the delivery address", async () => {
    const { spokenText } = await import("../web/src/voice.js");
    expect(spokenText("Your order (ord_14qLbLgs3m0o) is placed!\n- **Order ID:** `ord_Pp-TXf_F0FK9`\n- **Deliver to:** Flat 1, Test House\n- Total: ₹136")).toBe("Your order is placed!\n\nTotal: 136 rupees");
    expect(spokenText("Masala Dosa — ₹272 (38 mins mein delivery, 12th Main, Indiranagar).", "12th Main, Indiranagar")).toBe("Masala Dosa, 272 rupees (38 mins mein delivery).");
    expect(spokenText("It reaches you at 12th Main, Indiranagar in 31 minutes. Delivery ETA: 31 minutes", "12th Main, Indiranagar")).toBe("It reaches you in 31 minutes. Arriving in 31 minutes");
  });
});

describe("speaking an order", () => {
  /** Stands in for the browser's recogniser, so a test can say words into it or make it fail. */
  class Mic {
    static last: Mic;
    onresult: any; onend: any; onerror: any;
    constructor() { Mic.last = this; }
    start() {} stop() { this.onend(); } abort() { this.onend(); }
    say(text: string, isFinal: boolean) { this.onresult({ results: [Object.assign([{ transcript: text }], { isFinal })] }); }
    fail(error: string) { this.onerror({ error }); this.onend(); }
  }
  const listen = async (browser: object = {}) => {
    vi.stubGlobal("window", { SpeechRecognition: Mic });
    vi.stubGlobal("navigator", browser);
    H.reset();
    const { useSpeechInput } = await import("../web/src/voice.js");
    const sent: string[] = [];
    const hook = () => H.render(() => useSpeechInput((t) => sent.push(t)), {});
    hook().start();
    return { sent, hook };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("shows the words while listening and sends them once at the end", async () => {
    const { sent, hook } = await listen();
    expect(hook().listening).toBe(true);
    Mic.last.say("masala", false);
    expect(hook().hearing).toBe("masala");
    Mic.last.say("masala dosa", true);
    Mic.last.say("masala dosa", true); // some phones repeat the final result
    expect(sent).toEqual([]);
    Mic.last.stop();
    expect(sent).toEqual(["masala dosa"]);
    expect(hook()).toMatchObject({ listening: false, hearing: "", problem: "" });
  });
  it("turns misheard Hinglish back into what was said, and leaves egg dishes alone", async () => {
    const { correctHeard } = await import("../web/src/voice.js");
    for (const [heard, said] of [
      ["Egg regular power bhaji", "ek regular pav bhaji"], ["egg masala dose", "ek masala dosa"], ["egg jeera rice", "ek jeera rice"], ["two water pow please", "two vada pav please"],
      ["egg fried rice", "egg fried rice"], ["Egg biryani", "Egg biryani"], ["egg", "egg"], ["no egg please", "no egg please"], ["yes please", "yes please"], ["a glass of water", "a glass of water"],
    ]) expect(correctHeard(heard!), heard).toBe(said);
  });
  it("says so when it heard a voice but no words: browsers call that a normal end", async () => {
    const { sent, hook } = await listen();
    Mic.last.say("", true);
    Mic.last.onend();
    expect(hook().problem).toMatch(/didn't catch that/);
    expect(sent).toEqual([]);
    const second = await listen();
    second.hook().stop(); // stopped by the user before saying anything: nothing to explain
    expect(second.hook().problem).toBe("");
  });
  it("says why when it can't listen, and sends nothing", async () => {
    for (const [error, browser, text] of [["network", { brave: {} }, /Brave doesn't support/], ["network", {}, /couldn't connect/], ["not-allowed", {}, /microphone is blocked/], ["no-speech", {}, /didn't hear anything/], ["audio-capture", {}, /No microphone/]] as const) {
      const { sent, hook } = await listen(browser);
      Mic.last.fail(error);
      expect(hook().problem, error).toMatch(text);
      expect(hook().listening).toBe(false);
      expect(sent).toEqual([]);
    }
  });
});
