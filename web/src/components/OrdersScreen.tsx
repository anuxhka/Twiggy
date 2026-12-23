import { useEffect, useState } from "react";
import { api, type Order } from "../api";
import { OrderTracker } from "./OrderTracker";

const FINISHED: Record<string, string> = { DELIVERED: "Delivered", CANCELLED: "Cancelled" };
const itemsOf = (o: Order) => o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ");

/** Nothing left to track: what it was, what it cost, when, and how it ended. */
function FinishedOrder({ order: o }: { order: Order }) {
  const placed = o.timeline[0]?.at;
  return (
    <div className="text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-base font-semibold">{o.restaurant.name}</span>
        <span className="shrink-0 tabular-nums">₹{o.total}</span>
      </div>
      <p className="mt-0.5 text-stone-600">{itemsOf(o)}</p>
      <p className="mt-1 text-xs text-stone-500">
        <span className={o.status === "DELIVERED" ? "font-medium text-green-800" : "font-medium text-stone-700"}>{FINISHED[o.status]}</span>
        {placed && `, ordered ${new Date(placed).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`}
      </p>
    </div>
  );
}

export function OrdersScreen() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState("");
  const load = () => {
    setError("");
    api<{ orders: Order[] }>("/api/orders").then((r) => setOrders(r.orders)).catch((err) => setError((err as Error).message));
  };
  useEffect(load, []);
  return (
    <div className="h-full overflow-y-auto px-4 py-6">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">Your orders</h1>
        {/* A failed load is an error, not "no orders yet". */}
        {error && (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            Couldn't load your orders: {error} <button onClick={load} className="ml-1 underline">Try again</button>
          </p>
        )}
        {orders === null && !error && <p className="mt-4 text-stone-500">Loading…</p>}
        {orders?.length === 0 && <p className="mt-4 text-stone-500">No orders yet. Ask Genie for something tasty.</p>}
        <div className="mt-6 divide-y divide-line border-t border-line">
          {orders?.map((o) => (
            <div key={o.order_id} className="py-5">
              {FINISHED[o.status] ? <FinishedOrder order={o} /> : <><p className="text-sm text-stone-600">{itemsOf(o)}</p><OrderTracker initial={o} plain /></>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
