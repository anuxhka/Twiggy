// Menu rows under a Genie reply: the dishes its search_restaurants / get_menu
// calls found, each with a one-tap "Add" that goes straight to the cart API.
// The server re-checks every add (diet, allergens, open, one restaurant per cart).
import { useEffect, useRef, useState } from "react";
import { api, ApiError, type Cart } from "../api";
import { CheckIcon } from "./Icons";

export interface DishCardData {
  id: string; name: string; price: number; veg_type: string; eta_minutes: number;
  restaurant: { id: string; name: string };
}

/** Tools whose results carry dishes worth showing as cards. */
export const DISH_TOOLS = new Set(["search_restaurants", "get_menu"]);

const VEG_DOT: Record<string, string> = { veg: "border-green-600 after:bg-green-600", egg: "border-amber-500 after:bg-amber-500", nonveg: "border-red-600 after:bg-red-600" };
const VEG_LABEL: Record<string, string> = { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" };

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function toCard(d: unknown, r: unknown): DishCardData | null {
  if (!isObj(d) || !isObj(r)) return null;
  if (typeof d.id !== "string" || typeof d.name !== "string" || typeof d.price !== "number") return null;
  if (typeof r.id !== "string" || typeof r.name !== "string") return null;
  return {
    id: d.id, name: d.name, price: d.price, veg_type: String(d.veg_type ?? ""),
    eta_minutes: typeof d.eta_minutes === "number" ? d.eta_minutes : 0,
    restaurant: { id: r.id, name: r.name },
  };
}

/**
 * Up to `max` dishes from the last successful dish tool of a turn. Search results
 * are interleaved across restaurants (1st of each, then 2nd of each...) for variety.
 * Closed restaurants and dishes the user can't have are skipped: "Add" would fail.
 */
export function dishesFromTools(tools: { name: string; ok?: boolean; data?: unknown }[], max = 4): DishCardData[] {
  const last = [...tools].reverse().find((t) => t.ok && DISH_TOOLS.has(t.name) && isObj(t.data));
  if (!last) return [];
  const data = last.data as Obj;
  const out: DishCardData[] = [];
  const seen = new Set<string>();
  const push = (c: DishCardData | null) => {
    if (c && !seen.has(c.id) && out.length < max) {
      seen.add(c.id);
      out.push(c);
    }
  };
  if (last.name === "get_menu") {
    if (data.accepting_orders === false || !Array.isArray(data.dishes)) return [];
    const dishes = (data.dishes as unknown[]).filter((d) => isObj(d) && d.allowed_for_you !== false) as Obj[];
    dishes.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0));
    for (const d of dishes) push(toCard(d, data.restaurant));
    return out;
  }
  const results = (Array.isArray(data.results) ? data.results : []).filter(
    (r: unknown) => isObj(r) && Array.isArray(r.top_dishes) && !(isObj(r.restaurant) && r.restaurant.is_open === false),
  ) as Obj[];
  const depth = Math.max(0, ...results.map((r) => r.top_dishes.length as number));
  for (let i = 0; i < depth && out.length < max; i++)
    for (const r of results) if (i < r.top_dishes.length) push(toCard(r.top_dishes[i], r.restaurant));
  return out;
}

type AddState = { kind: "idle" } | { kind: "busy" } | { kind: "added" } | { kind: "conflict" } | { kind: "error"; message: string };

function DishCard({ d, onCart }: { d: DishCardData; onCart: (c: Cart) => void }) {
  const [state, setState] = useState<AddState>({ kind: "idle" });
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const add = async (replace: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ kind: "busy" });
    try {
      const cart = await api<Cart>("/api/cart/items", { body: { dish_id: d.id, quantity: 1, ...(replace ? { replace_cart: true } : {}) } });
      onCart(cart);
      setState({ kind: "added" });
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState({ kind: "idle" }), 1500);
    } catch (err) {
      if (err instanceof ApiError && err.code === "CART_CONFLICT") setState({ kind: "conflict" });
      else setState({ kind: "error", message: (err as Error).message || "Couldn't add this dish." });
    } finally {
      inFlight.current = false;
    }
  };

  const busy = state.kind === "busy";
  return (
    <li className="py-3 text-sm">
      <div className="flex items-start gap-2.5">
        <span role="img" aria-label={VEG_LABEL[d.veg_type] ?? d.veg_type}
          className={`relative mt-1 h-3 w-3 shrink-0 rounded-sm border after:absolute after:inset-[2px] after:rounded-full ${VEG_DOT[d.veg_type] ?? "border-control"}`} />
        <div className="min-w-0 flex-1">
          <div className="break-words font-medium leading-snug">{d.name}</div>
          <div className="truncate text-xs text-stone-500">{d.restaurant.name}{d.eta_minutes > 0 && <>, ~{d.eta_minutes} min</>}</div>
        </div>
        <span className="mt-1 shrink-0 font-medium tabular-nums text-stone-800">₹{d.price}</span>
        <button type="button" onClick={() => add(false)} disabled={busy || state.kind === "conflict"} aria-label={`Add ${d.name} to cart`}
          className={`press min-w-16 shrink-0 rounded-lg border px-3 py-1 text-sm font-medium disabled:opacity-50 ${state.kind === "added" ? "border-green-200 bg-green-50 text-green-800" : "border-control text-brand-700 hover:bg-brand-50"}`}>
          {busy ? "Adding…" : state.kind === "added" ? <span className="inline-flex items-center gap-1">Added <CheckIcon size={14} /></span> : "Add"}
        </button>
      </div>
      {state.kind === "conflict" && (
        <div className="mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
          Your cart has dishes from another restaurant. Replace it?
          <div className="mt-1.5 flex gap-2">
            <button type="button" onClick={() => add(true)} className="rounded-md bg-brand-600 px-2 py-1 font-medium text-white hover:bg-brand-700">Replace cart</button>
            <button type="button" onClick={() => setState({ kind: "idle" })} className="rounded-md border border-control bg-white px-2 py-1 hover:bg-stone-50">Keep my cart</button>
          </div>
        </div>
      )}
      {state.kind === "error" && <p role="alert" className="mt-2 rounded-lg bg-red-50 px-2 py-1.5 text-xs text-red-700">{state.message}</p>}
    </li>
  );
}

export function DishCards({ dishes, onCart }: { dishes: DishCardData[]; onCart: (c: Cart) => void }) {
  if (!dishes.length) return null;
  return (
    <ul className="mt-3 divide-y divide-line border-y border-line" aria-label="Dishes Genie found">
      {dishes.map((d) => <DishCard key={d.id} d={d} onCart={onCart} />)}
    </ul>
  );
}
