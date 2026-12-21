import { useEffect, useState } from "react";
import { api, type Order } from "../api";
import { OrderTracker } from "./OrderTracker";

export function OrdersScreen() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  useEffect(() => {
    api<{ orders: Order[] }>("/api/orders").then((r) => setOrders(r.orders)).catch(() => setOrders([]));
  }, []);
  return (
    <div className="h-full overflow-y-auto px-4 py-6">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-xl font-semibold">Your orders</h1>
        {orders === null && <p className="mt-4 text-stone-500">Loading…</p>}
        {orders?.length === 0 && <p className="mt-4 text-stone-500">No orders yet. Ask Genie for something tasty.</p>}
        <div className="mt-4 space-y-3">
          {orders?.map((o) => (
            <div key={o.order_id}>
              <div className="text-xs text-stone-500">{new Date(o.timeline[0]?.at ?? Date.now()).toLocaleString("en-IN")} · {o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</div>
              <OrderTracker initial={o} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
