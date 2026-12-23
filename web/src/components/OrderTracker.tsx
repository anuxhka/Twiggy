// Live order card. Subscribes to the server's SSE stream and re-renders on each status push (G3).
//
// Between pushes the card keeps itself alive on the client: a 1-second tick drives the ETA
// countdown and the progress bar from the timeline's planned times (the server's status is a
// pure function of time, so those times are the plan). The tick is clamped to the window of
// the status the server last confirmed, so a fast/slow device clock or a stream that lags a
// couple of seconds can never show the rider ahead of (or behind) the real status.
import { useEffect, useRef, useState } from "react";
import { api, ApiError, streamSse, type Order } from "../api";
import { HomeIcon, ScooterIcon } from "./Icons";

const LABELS: Record<string, string> = {
  PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};
const SENTENCES: Record<string, string> = {
  PLACED: "Waiting for the restaurant to accept your order",
  ACCEPTED: "The restaurant has accepted your order",
  PREPARING: "The kitchen is preparing your food",
  OUT_FOR_DELIVERY: "Your rider is on the way",
  DELIVERED: "Delivered. Enjoy your meal!",
  CANCELLED: "This order was cancelled",
};
const FINAL = ["DELIVERED", "CANCELLED"];
const isFinal = (status: string) => FINAL.includes(status);

/** Statuses the server may legitimately want us to retry on; every other 4xx is permanent. */
const RETRYABLE_4XX = [408, 425, 429];
/** A stream that stays open at least this long counts as healthy (resets the backoff). */
const HEALTHY_STREAM_MS = 30_000;
const MAX_BACKOFF_MS = 15_000;

type Link = { state: "live" } | { state: "reconnecting" } | { state: "stopped"; message: string };

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
const clockTime = (iso: string | null | undefined) => {
  const t = ms(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "";
};

/** Everything time-dependent on the card, derived from the order and the current client time. */
function track(order: Order, now: number) {
  const at = (status: string) => ms(order.timeline.find((t) => t.status === status)?.at);
  const start = at("PLACED");
  const end = Number.isFinite(ms(order.estimated_delivery_at)) ? ms(order.estimated_delivery_at) : at("DELIVERED");
  const rideStart = at("OUT_FOR_DELIVERY");

  // Clamp "now" into [last reached step, next unreached step] of the server's latest snapshot.
  let lo = -Infinity;
  let hi = Infinity;
  for (const t of order.timeline) {
    const tAt = ms(t.at);
    if (!Number.isFinite(tAt)) continue;
    if (t.reached) lo = Math.max(lo, tAt);
    else hi = Math.min(hi, tAt);
  }
  const effective = Math.min(Math.max(now, lo), hi);

  const span = end - start;
  const fill = order.status === "DELIVERED" ? 1 : span > 0 ? clamp01((effective - start) / span) : 0;
  const ridePos = span > 0 ? clamp01((rideStart - start) / span) : 0;
  // The rider waits at the restaurant until it is out for delivery, then rides the head of the fill.
  const rider = order.status === "DELIVERED" ? 1 : order.status === "OUT_FOR_DELIVERY" ? Math.max(fill, ridePos) : 0;
  const remainingMs = Number.isFinite(end) ? end - effective : NaN;
  return { fill, ridePos, rider, remainingMs, hasPlan: Number.isFinite(start) && Number.isFinite(end) && span > 0 };
}

function etaText(remainingMs: number, fallbackMinutes: number) {
  if (!Number.isFinite(remainingMs)) return `${fallbackMinutes} min`;
  if (remainingMs <= 0) return "Arriving now";
  if (remainingMs < 60_000) return "<1 min";
  return `${Math.ceil(remainingMs / 60_000)} min`;
}

function stopMessage(status: number) {
  if (status === 401) return "Live updates stopped: please sign in again.";
  if (status === 403 || status === 404) return "Live updates aren't available for this order.";
  return `Live updates stopped (error ${status}).`;
}

/** `plain`: no lines around it, for lists that draw their own. */
export function OrderTracker({ initial, plain = false }: { initial: Order; plain?: boolean }) {
  const [order, setOrder] = useState(initial);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [link, setLink] = useState<Link>({ state: "live" });
  const [cancelling, setCancelling] = useState(false);
  const cancelInFlight = useRef(false); // a ref, so a fast double-click can't slip past before re-render
  const done = isFinal(order.status);

  // 1-second tick for the countdown and the rider. Stops (and is cleared) once the order is final.
  useEffect(() => {
    if (done) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [done]);

  // Live stream. Reconnects until the order is final (the server closes streams after ~4 min),
  // with exponential backoff for failures and short-lived streams, and gives up on permanent
  // errors (401/403/404...). Aborts as soon as the order becomes final locally (e.g. after cancel).
  useEffect(() => {
    if (done) return;
    const ctrl = new AbortController();
    const { signal } = ctrl;
    const sleep = (delay: number) =>
      new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, delay);
        signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
      });

    (async () => {
      let failures = 0;
      while (!signal.aborted) {
        let final = false;
        const openedAt = Date.now();
        try {
          await streamSse(`/api/orders/${initial.order_id}/events`, { signal }, (event, data: Order) => {
            if (event !== "status") return;
            final = isFinal(data.status);
            // Never let a late snapshot overwrite a final state we already have (e.g. our own cancel).
            setOrder((prev) => (isFinal(prev.status) ? prev : data));
            setNow(Date.now());
            setLink({ state: "live" });
          });
        } catch (err) {
          if (signal.aborted) return;
          if (err instanceof ApiError && err.status >= 400 && err.status < 500 && !RETRYABLE_4XX.includes(err.status)) {
            setLink({ state: "stopped", message: stopMessage(err.status) });
            return;
          }
          setLink({ state: "reconnecting" });
        }
        if (final || signal.aborted) return;
        // A stream that ended quickly (or failed) backs off; a long, healthy one reconnects after 1 s.
        failures = Date.now() - openedAt >= HEALTHY_STREAM_MS ? 0 : failures + 1;
        await sleep(failures === 0 ? 1000 : Math.min(MAX_BACKOFF_MS, 1000 * 2 ** failures));
      }
    })();

    return () => ctrl.abort();
  }, [initial.order_id, done]);

  const cancel = async () => {
    if (cancelInFlight.current) return;
    cancelInFlight.current = true;
    setError("");
    setCancelling(true);
    try {
      setOrder(await api<Order>(`/api/orders/${order.order_id}/cancel`, { method: "POST" }));
    } catch (err) {
      // Already cancelled (a lost reply, or another tab): show that, not an error.
      const now = await api<Order>(`/api/orders/${order.order_id}`).catch(() => null);
      if (now) setOrder(now);
      if (now?.status !== "CANCELLED") setError((err as Error).message);
    } finally {
      cancelInFlight.current = false;
      setCancelling(false);
    }
  };

  const cancelled = order.status === "CANCELLED";
  const delivered = order.status === "DELIVERED";
  const t = track(order, now);
  const simSpeed = (order as Order & { simulation_speed?: number }).simulation_speed;
  const timelineAt = (status: string) => order.timeline.find((e) => e.status === status)?.at;

  const eta = cancelled ? "Cancelled" : delivered ? `Delivered at ${clockTime(timelineAt("DELIVERED"))}`.trim() : etaText(t.remainingMs, order.minutes_remaining);
  const etaSub = cancelled
    ? clockTime(timelineAt("CANCELLED")) && `at ${clockTime(timelineAt("CANCELLED"))}`
    : delivered
      ? ""
      : clockTime(order.estimated_delivery_at) && `Arriving around ${clockTime(order.estimated_delivery_at)}`;
  const sentence = order.status === "OUT_FOR_DELIVERY" && t.remainingMs <= 0 ? "Your rider is almost at your door" : SENTENCES[order.status] ?? LABELS[order.status] ?? order.status;
  const currentIndex = order.timeline.findIndex((e) => e.status === order.status);
  // Smooth 1-second glides between ticks; none at all for final states or with prefers-reduced-motion.
  const glide = (property: string) => (done ? "" : `${property} duration-1000 ease-linear motion-reduce:transition-none`);

  return (
    <div className={`mt-2 min-w-0 text-sm ${plain ? "" : "border-y border-line py-4"}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 truncate text-base font-semibold">{order.restaurant.name}</div>
        <span className={`shrink-0 text-sm font-medium ${cancelled ? "text-stone-600" : delivered ? "text-green-800" : "text-brand-700"}`}>
          {LABELS[order.status] ?? order.status}
        </span>
      </div>
      <div className="mt-0.5 text-xs text-stone-500">
        ₹{order.total}, order {order.order_id}
      </div>

      {/* Big ETA + one-line status */}
      <div className="mt-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span
            className={`font-semibold tabular-nums ${done ? "text-lg" : "text-2xl"} ${cancelled ? "text-stone-700" : delivered ? "text-green-800" : "text-brand-700"}`}
          >
            {eta}
          </span>
          {etaSub && <span className="text-xs text-stone-500">{etaSub}</span>}
        </div>
        <p className="text-stone-700" aria-live="polite">{sentence}</p>
      </div>

      {/* Progress track: restaurant on the left, you on the right */}
      {!cancelled && t.hasPlan && (
        <div className="mt-3">
          <div
            className="relative mx-2 h-6"
            role="progressbar"
            aria-label="Delivery progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(t.fill * 100)}
            aria-valuetext={delivered ? "Delivered" : `${eta} to go`}
          >
            <div className="absolute inset-x-0 bottom-1 h-1.5 overflow-hidden rounded-full bg-stone-200">
              <div
                className={`h-full w-full origin-left rounded-full ${delivered ? "bg-green-600" : "bg-brand-500"} ${glide("transition-transform")}`}
                style={{ transform: `scaleX(${t.fill})` }}
              />
            </div>
            {/* Where the ride starts */}
            <div aria-hidden className="absolute bottom-0.5 h-2.5 w-px bg-stone-400" style={{ left: `${t.ridePos * 100}%` }} />
            <span
              aria-hidden
              className={`absolute bottom-2 -translate-x-1/2 select-none text-base leading-none ${glide("transition-[left]")}`}
              style={{ left: `${t.rider * 100}%` }}
            >
              {delivered ? <HomeIcon size={18} className="text-green-700" /> : <ScooterIcon size={20} className="text-brand-600" />}
            </span>
          </div>
          <div className="mt-1 flex justify-between gap-3 text-[11px] text-stone-500">
            <span className="min-w-0 truncate">{order.restaurant.name}</span>
            <span className="min-w-0 truncate text-right" title={order.deliver_to}>{order.deliver_to || "You"}</span>
          </div>
        </div>
      )}

      {/* Compact steps */}
      <ol className="mt-3 flex items-start gap-1" aria-label="Order progress">
        {order.timeline.map((s, i) => {
          const current = i === currentIndex;
          const stop = s.status === "CANCELLED";
          const dot = stop ? "bg-stone-500" : s.reached ? "bg-brand-600" : "bg-stone-300";
          const line = (reached: boolean | undefined) => (reached ? (cancelled ? "bg-stone-400" : "bg-brand-500") : "bg-stone-200");
          return (
            <li key={s.status} className="flex min-w-0 flex-1 flex-col items-center gap-1" aria-current={current ? "step" : undefined}>
              <div className="flex w-full items-center">
                <div className={`h-1 flex-1 rounded ${i === 0 ? "invisible" : line(s.reached)}`} />
                <div className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot} ${current && !done ? "ring-4 ring-brand-200" : ""}`} />
                <div className={`h-1 flex-1 rounded ${i === order.timeline.length - 1 ? "invisible" : line(order.timeline[i + 1]?.reached)}`} />
              </div>
              <span className={`max-w-full truncate text-[10px] ${current ? "font-semibold text-stone-900" : s.reached ? "text-stone-700" : "text-stone-500"}`}>
                {LABELS[s.status] ?? s.status}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {order.can_cancel ? (
          <button onClick={cancel} disabled={cancelling} className="text-xs text-red-700 underline disabled:opacity-60">
            {cancelling ? "Cancelling…" : "Cancel order"}
          </button>
        ) : (
          <span />
        )}
        <span className="text-[11px] text-stone-500">
          {link.state === "reconnecting" && !done && "Reconnecting… "}
          Times simulated{simSpeed && simSpeed !== 1 ? ` (${simSpeed}× speed)` : ""}
        </span>
      </div>
      {link.state === "stopped" && !done && <p className="mt-1 text-xs text-stone-500">{link.message}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
    </div>
  );
}
