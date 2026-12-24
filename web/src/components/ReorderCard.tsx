// One-tap reorder on the home screen: shows the user's last order and rebuilds
// it through the same REST checkout the app uses everywhere (cart -> preview ->
// explicit yes, twice above ₹2,000 -> place). The server re-checks every item, so
// a dish that is no longer safe or available is refused with its own message.
import { useEffect, useRef, useState } from "react";
import { api, placeOrder, UnsureError, type Cart, type Order, type Preview } from "../api";
import { answersSecondAsk } from "../secondYes";
import { OrderTracker } from "./OrderTracker";
import { PreviewSummary } from "./PreviewSummary";

/** Newest order worth repeating: a delivered one if any, never a cancelled one or part of a group order (friends' dishes). */
export function pickReorder(orders: Order[]): Order | null {
  const usable = orders.filter((o) => o.status !== "CANCELLED" && o.items.length > 0 && !o.group_id);
  return usable.find((o) => o.status === "DELIVERED") ?? usable[0] ?? null;
}

function whenOrdered(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.round((now - t) / 60_000);
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (mins < 1) return "just now";
  if (mins < 60) return rtf.format(-mins, "minute");
  if (mins < 24 * 60) return rtf.format(-Math.round(mins / 60), "hour");
  if (mins < 7 * 24 * 60) return rtf.format(-Math.round(mins / (24 * 60)), "day");
  return new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

type Line = { dish_id: string; quantity: number; name: string };

/**
 * Makes the cart exactly `wanted` and returns its preview. The first add starts a new
 * cart, and the server checks that dish before it clears anything. If something fails
 * after the cart was changed (a later dish is refused, the preview fails), the cart the
 * user had is put back: a failed reorder must not cost them what they had picked.
 */
export async function rebuildCart(call: typeof api, wanted: Line[], onCart: (c: Cart) => void): Promise<Preview> {
  const before = (await call<Cart>("/api/cart")).items; // asked for, not assumed: the screen's copy may not have loaded
  let changed = false;
  const fill = async (items: Line[]) => {
    for (const [i, item] of items.entries()) {
      try {
        onCart(await call<Cart>("/api/cart/items", { body: { dish_id: item.dish_id, quantity: item.quantity, ...(i === 0 ? { replace_cart: true } : {}) } }));
        changed = true;
      } catch (err) {
        throw new Error(`${item.name}: ${(err as Error).message}`);
      }
    }
  };
  try {
    await fill(wanted);
    return await call<Preview>("/api/orders/preview", { method: "POST" });
  } catch (err) {
    if (!changed) throw err;
    let restored = true;
    try {
      if (before.length) await fill(before);
      else onCart(await call<Cart>("/api/cart", { method: "DELETE" }));
    } catch {
      restored = false;
    }
    throw new Error(`${(err as Error).message}${restored ? "" : " Your earlier cart couldn't be put back; check it before ordering."}`);
  }
}

/** Lines shown on the bill before the rest is summed up as "and N more". */
const MAX_LINES = 5;

export function ReorderCard({ cart, onCart }: { cart: Cart | null; onCart: (c: Cart) => void }) {
  const [last, setLast] = useState<Order | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [step, setStep] = useState(0); // 1 = asked to confirm a high-value total a second time
  const [placed, setPlaced] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A ref, not just state: two clicks in the same tick must never send two requests.
  const inFlight = useRef(false);
  const askedAt = useRef(0); // when the "confirm once more" question appeared

  useEffect(() => {
    let live = true;
    api<{ orders: Order[] }>("/api/orders")
      .then(({ orders }) => live && setLast(pickReorder(orders)))
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const guard = async (fn: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const reorder = () => guard(async () => {
    if (!last) return;
    setPreview(null);
    setStep(0);
    try {
      setPreview(await rebuildCart(api, last.items, onCart));
    } catch (err) {
      setError(`Couldn't reorder. ${(err as Error).message}`);
    }
  });

  const place = () => guard(async () => {
    if (!preview) return;
    if (preview.high_value && step === 0) {
      setStep(1); // above ₹2,000: ask once more before placing
      askedAt.current = Date.now();
      return;
    }
    if (preview.high_value && !answersSecondAsk(askedAt.current)) return; // the second click of a double-click
    try {
      const order = await placeOrder({ confirmation_id: preview.confirmation_id, ...(preview.high_value ? { acknowledge_total: preview.total } : {}) });
      setPreview(null);
      setStep(0);
      setPlaced(order);
      api<Cart>("/api/cart").then(onCart).catch(() => {});
    } catch (err) {
      setError((err as Error).message);
      // We don't know if it went through: keep this preview, because pressing yes again reuses
      // its one-time id and can't order twice. "Order again" would.
      if (err instanceof UnsureError) return;
      // The confirmation is spent or stale (cart changed, expired): start over.
      setPreview(null);
      setStep(0);
    }
  });

  if (placed) return <div className="w-full md:w-80 md:shrink-0"><OrderTracker initial={placed} /></div>;
  if (!last) return null;

  const shown = last.items.length > MAX_LINES ? last.items.slice(0, MAX_LINES - 1) : last.items;
  const hidden = last.items.length - shown.length;
  const when = whenOrdered(last.placed_at);
  const cartCount = cart?.item_count ?? 0;

  return (
    <section aria-label="Order again" className="bill w-full text-sm md:w-80 md:shrink-0">
      {!preview && (
        <>
          <h3 className="break-words text-base font-semibold leading-snug">{last.restaurant.name}</h3>
          <p className="text-xs text-stone-500">Your last order{when && `, ${when}`}</p>
          <ul className="mt-3 space-y-1">
            {shown.map((i) => (
              <li key={i.dish_id} className="flex items-baseline gap-2">
                <span className="w-4 shrink-0 text-stone-500">{i.quantity}</span>
                <span className="min-w-0 flex-1 break-words">{i.name}</span>
                <span className="shrink-0">₹{i.quantity * i.unit_price}</span>
              </li>
            ))}
            {hidden > 0 && <li className="pl-6 text-stone-500">and {hidden} more</li>}
          </ul>
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-dashed border-control pt-3">
            <span className="text-lg font-semibold">₹{last.total}</span>
            <button type="button" onClick={reorder} disabled={busy}
              className="press rounded-lg bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700 disabled:opacity-50">
              {busy ? "Building your cart…" : "Order again"}
            </button>
          </div>
          {cartCount > 0 && <p className="mt-2 text-xs text-stone-500">This replaces the {cartCount} item{cartCount === 1 ? "" : "s"} in your cart.</p>}
        </>
      )}
      {preview && (
        <div>
          <PreviewSummary p={preview} />
          {step === 1 && <div className="mt-2 rounded bg-amber-100 px-2 py-1 text-xs text-amber-900">This is above ₹2,000. Please confirm ₹{preview.total} once more.</div>}
          <div className="mt-4 flex gap-2">
            <button type="button" onClick={place} disabled={busy} className="press rounded-lg bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700 disabled:opacity-50">
              {busy ? "Placing…" : step === 1 ? `Yes, ₹${preview.total}` : "Yes, place it"}
            </button>
            <button type="button" onClick={() => { setPreview(null); setStep(0); }} disabled={busy} className="rounded-lg border border-control bg-white px-4 py-1.5 hover:bg-stone-50 disabled:opacity-50">No</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-red-700">{error}</p>}
    </section>
  );
}
