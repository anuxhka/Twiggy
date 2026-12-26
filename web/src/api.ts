// Browser-side API helpers: bearer-token fetch and a small SSE reader.
// We read SSE with fetch() (not EventSource) so we can send the Authorization
// header and POST a body.
const TOKEN_KEY = "twiggy_token";

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

/** Fired on window when a request is refused with 401 while a token is stored (App logs out). */
export const UNAUTHORIZED_EVENT = "twiggy:unauthorized";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

/** Turns a non-OK response into an ApiError carrying the server's message (validation issues, else `error`). */
async function errorFrom(res: Response, hadToken: boolean): Promise<ApiError> {
  if (res.status === 401 && hadToken && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
  // A body of JSON `null` (or a non-object) must not crash the error path.
  const parsed: unknown = await res.json().catch(() => null);
  const data = (parsed && typeof parsed === "object" ? parsed : {}) as { issues?: unknown; error?: unknown; code?: unknown; details?: unknown };
  const issues = Array.isArray(data.issues)
    ? data.issues.map((i: { path?: string; message?: string }) => (i?.path === "phone" ? i.message : `${i?.path ?? ""}: ${i?.message ?? ""}`)).join("; ")
    : "";
  const message = issues || (typeof data.error === "string" && data.error) || `Request failed (${res.status})`;
  return new ApiError(message, res.status, typeof data.code === "string" ? data.code : undefined, data.details && typeof data.details === "object" ? (data.details as Record<string, unknown>) : undefined);
}

/** The request never got an answer: offline, or the connection dropped. It may or may not have been carried out. */
export class NetworkError extends Error {
  constructor() {
    super("Can't reach Twiggy. Check your connection and try again.");
  }
}

/** fetch(), with the browser's "Failed to fetch" turned into something a person can act on. */
async function request(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new NetworkError();
  }
}

/**
 * Calls back when this browser's login changes under us: another tab logged in as someone
 * else, or logged out. Tabs share one saved token, so without this a tab still showing the
 * first person would send its requests (even a profile save) as the second.
 */
export function watchLogin(onChange: () => void): () => void {
  const mine = getToken();
  const check = () => {
    if (getToken() !== mine) onChange();
  };
  window.addEventListener("storage", check);
  window.addEventListener("focus", check);
  return () => {
    window.removeEventListener("storage", check);
    window.removeEventListener("focus", check);
  };
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  const res = await request(path, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) throw await errorFrom(res, !!token);
  return ((await res.json().catch(() => null)) ?? {}) as T;
}

/**
 * Streams Server-Sent Events from path, calling onEvent(eventName, parsedData) for each.
 * Follows the SSE framing rules: \r\n, \n and \r all end a line; comment lines are skipped;
 * an event is dispatched at a blank line. A `data:` payload that is not JSON is skipped
 * rather than ending the stream.
 */
export async function streamSse(
  path: string,
  opts: { body?: unknown; signal?: AbortSignal },
  onEvent: (event: string, data: any) => void,
): Promise<void> {
  const token = getToken();
  const res = await request(path, {
    method: opts.body ? "POST" : "GET",
    headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  });
  if (!res.ok) throw await errorFrom(res, !!token);
  if (!res.body) throw new ApiError(`Stream failed (${res.status})`, res.status);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let event = "message";
  let dataLines: string[] = [];
  let first = true;

  const dispatch = () => {
    if (dataLines.length) {
      let data: unknown;
      let ok = true;
      try {
        data = JSON.parse(dataLines.join("\n"));
      } catch {
        ok = false; // not JSON (e.g. "[DONE]"): skip this event, keep the stream
      }
      if (ok) onEvent(event, data);
    }
    event = "message";
    dataLines = [];
  };
  const handleLine = (line: string) => {
    if (line === "") return dispatch();
    if (line.startsWith(":")) return; // comment / keep-alive
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value.trim() || "message";
    else if (field === "data") dataLines.push(value);
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      if (first && buffer.length) {
        if (buffer.charCodeAt(0) === 0xfeff) buffer = buffer.slice(1);
        first = false;
      }
      // Split off complete lines. A trailing \r is kept in the buffer: the next chunk may start
      // with the \n of the same \r\n pair.
      let start = 0;
      for (let i = 0; i < buffer.length; i++) {
        const ch = buffer[i];
        if (ch === "\n") {
          handleLine(buffer.slice(start, i));
          start = i + 1;
        } else if (ch === "\r") {
          if (i + 1 === buffer.length) break; // wait for the next chunk to see if \n follows
          handleLine(buffer.slice(start, i));
          if (buffer[i + 1] === "\n") i++;
          start = i + 1;
        }
      }
      buffer = buffer.slice(start);
    }
    // A lone \r at the very end of the stream still ends its line; an unterminated event is
    // discarded, as the spec says.
    if (buffer.endsWith("\r")) handleLine(buffer.slice(0, -1));
  } finally {
    // Release the connection even if onEvent threw or the caller aborted.
    reader.cancel().catch(() => {});
  }
}

/** We asked for an order to be placed and don't know whether it was. */
export class UnsureError extends Error {
  constructor() {
    super("We couldn't confirm whether your order went through. Check Orders before trying again.");
  }
}

/**
 * Places an order, safely across a dropped connection. The confirmation id works once, so
 * sending it again can't order twice: either it goes through now, or the server answers with
 * the order it already became, and that one is shown.
 */
export async function placeOrder(body: { confirmation_id: string; acknowledge_total?: number }, waitsMs = [800, 2000]): Promise<Order> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await api<Order>("/api/orders", { body });
    } catch (err) {
      const placed = err instanceof ApiError && err.code === "CONFIRMATION_USED" && Array.isArray(err.details?.order_ids) ? err.details.order_ids[0] : null;
      if (placed) return await api<Order>(`/api/orders/${placed}`).catch(() => { throw new UnsureError(); });
      if (err instanceof ApiError && err.status < 500) throw err; // a clear no
      if (attempt >= waitsMs.length) throw new UnsureError();
      await new Promise((r) => setTimeout(r, waitsMs[attempt]));
    }
  }
}

// ---------- shared types (mirror the server's JSON) ----------
export interface User {
  id: string; email: string; name: string; phone: string; diet: "veg" | "jain" | "eggetarian" | "nonveg"; allergens: string[];
  budget: number; city: string; address: { line: string; flat: string; locality: string; lat: number; lng: number }; isEval: boolean;
}
export interface CartItem { dish_id: string; name: string; unit_price: number; quantity: number; line_total: number; veg_type: string; spice_level: number; allergens: string[] }
export interface Cart { restaurant: { id: string; name: string; is_open: boolean } | null; items: CartItem[]; item_count: number; total: number; eta_minutes: number | null; budget: number; warnings: string[] }
/** One "why it's safe" line the server verified at preview time (ok=false: a soft warning, e.g. over budget). */
export interface SafetyCheck { label: string; ok: boolean }
export interface Preview { confirmation_id: string; restaurant: { id: string; name: string }; items: { dish_id: string; name: string; unit_price: number; quantity: number; line_total: number }[]; total: number; eta_minutes: number; deliver_to: string; high_value: boolean; over_budget: boolean; budget: number; expires_at: string; safety_checks?: SafetyCheck[] }
export interface Order { order_id: string; status: string; restaurant: { id: string; name: string }; items: { dish_id: string; name: string; quantity: number; unit_price: number }[]; total: number; deliver_to: string; placed_at?: string; eta_minutes: number; minutes_remaining: number; estimated_delivery_at: string | null; timeline: { status: string; at: string; reached: boolean }[]; can_cancel: boolean; group_id?: string | null }
export interface Meta { cities: Record<string, { name: string; lat: number; lng: number }[]>; allergens: string[]; diets: string[] }
/** A spot on the map, from the address search or the pin (server/domain/geo.ts). */
export interface Place { title: string; line: string; area: string; city: string; lat: number; lng: number }
