// Live order card. Subscribes to the server's SSE stream and re-renders on each status push (G3).
import { useEffect, useState } from "react";
import { api, streamSse, type Order } from "../api";

const LABELS: Record<string, string> = {
  PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};
const FINAL = ["DELIVERED", "CANCELLED"];

export function OrderTracker({ initial }: { initial: Order }) {
  const [order, setOrder] = useState(initial);
  const [error, setError] = useState("");

  useEffect(() => {
    if (FINAL.includes(initial.status)) return;
    const ctrl = new AbortController();
    let stopped = false;
    // Reconnect until the order reaches a final state (the server closes streams after ~4 min).
    (async () => {
      while (!stopped) {
        let final = false;
        try {
          await streamSse(`/api/orders/${initial.order_id}/events`, { signal: ctrl.signal }, (event, data) => {
            if (event === "status") {
              setOrder(data);
              final = FINAL.includes(data.status);
            }
          });
        } catch {
          if (stopped) return;
          await new Promise((r) => setTimeout(r, 3000));
        }
        if (final) return;
      }
    })();
    return () => {
      stopped = true;
      ctrl.abort();
    };
  }, [initial.order_id, initial.status]);

  const cancel = async () => {
    setError("");
    try {
      setOrder(await api<Order>(`/api/orders/${order.order_id}/cancel`, { method: "POST" }));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const cancelled = order.status === "CANCELLED";
  return (
    <div className="mt-2 rounded-xl border border-stone-200 bg-white p-3 text-sm" aria-live="polite">
      <div className="flex items-center justify-between">
        <div className="font-medium">{order.restaurant.name}</div>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${cancelled ? "bg-stone-200 text-stone-700" : order.status === "DELIVERED" ? "bg-green-100 text-green-800" : "bg-brand-100 text-brand-700"}`}>
          {LABELS[order.status] ?? order.status}
        </span>
      </div>
      <div className="mt-0.5 text-xs text-stone-500">
        {order.order_id} · ₹{order.total}
        {!cancelled && order.status !== "DELIVERED" && ` · ~${order.minutes_remaining} min left (simulated)`}
      </div>
      {!cancelled && (
        <ol className="mt-3 flex items-center gap-1" aria-label="Order progress">
          {order.timeline.map((t, i) => (
            <li key={t.status} className="flex flex-1 flex-col items-center gap-1">
              <div className="flex w-full items-center">
                <div className={`h-1 flex-1 rounded ${i === 0 ? "invisible" : t.reached ? "bg-brand-500" : "bg-stone-200"}`} />
                <div className={`h-3 w-3 rounded-full ${t.reached ? "bg-brand-600" : "bg-stone-300"}`} />
                <div className={`h-1 flex-1 rounded ${i === order.timeline.length - 1 ? "invisible" : order.timeline[i + 1]?.reached ? "bg-brand-500" : "bg-stone-200"}`} />
              </div>
              <span className={`text-[10px] ${t.reached ? "text-stone-800" : "text-stone-400"}`}>{LABELS[t.status]}</span>
            </li>
          ))}
        </ol>
      )}
      {order.can_cancel && <button onClick={cancel} className="mt-3 text-xs text-red-700 underline">Cancel order</button>}
      {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
    </div>
  );
}
