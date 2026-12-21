// Browser-side API helpers: bearer-token fetch and a small SSE reader.
// We read SSE with fetch() (not EventSource) so we can send the Authorization
// header and POST a body.
const TOKEN_KEY = "twiggy_token";

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(path, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const issues = data.issues?.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`).join("; ");
    throw new ApiError(issues || data.error || `Request failed (${res.status})`, res.status, data.code);
  }
  return data as T;
}

/** Streams Server-Sent Events from path, calling onEvent(eventName, parsedData) for each. */
export async function streamSse(
  path: string,
  opts: { body?: unknown; signal?: AbortSignal },
  onEvent: (event: string, data: any) => void,
): Promise<void> {
  const token = getToken();
  const res = await fetch(path, {
    method: opts.body ? "POST" : "GET",
    headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  });
  if (!res.ok || !res.body) throw new ApiError(`Stream failed (${res.status})`, res.status);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let event = "message";
      const dataLines: string[] = [];
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length) onEvent(event, JSON.parse(dataLines.join("\n")));
    }
  }
}

// ---------- shared types (mirror the server's JSON) ----------
export interface User {
  id: string; email: string; name: string; diet: "veg" | "jain" | "eggetarian" | "nonveg"; allergens: string[];
  budget: number; city: string; address: { line: string; locality: string; lat: number; lng: number }; isEval: boolean;
}
export interface CartItem { dish_id: string; name: string; unit_price: number; quantity: number; line_total: number; veg_type: string; spice_level: number; allergens: string[] }
export interface Cart { restaurant: { id: string; name: string; is_open: boolean } | null; items: CartItem[]; item_count: number; total: number; eta_minutes: number | null; budget: number; warnings: string[] }
export interface Preview { confirmation_id: string; restaurant: { id: string; name: string }; items: { dish_id: string; name: string; unit_price: number; quantity: number; line_total: number }[]; total: number; eta_minutes: number; deliver_to: string; high_value: boolean; over_budget: boolean; budget: number; expires_at: string }
export interface Order { order_id: string; status: string; restaurant: { id: string; name: string }; items: { dish_id: string; name: string; quantity: number; unit_price: number }[]; total: number; deliver_to: string; eta_minutes: number; minutes_remaining: number; estimated_delivery_at: string | null; timeline: { status: string; at: string; reached: boolean }[]; can_cancel: boolean }
export interface Meta { cities: Record<string, { name: string }[]>; allergens: string[]; diets: string[] }
