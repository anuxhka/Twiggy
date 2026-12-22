// Order-status simulator.
//
// Status is a pure function of (placed_at, prep, travel, now): no timers have
// to survive for an order to progress. That makes it correct on serverless
// hosts (where processes freeze between requests) and trivially testable.
// syncOrder() writes reached statuses to order_events when anyone reads the
// order; a background ticker (index.ts) does the same on long-running servers.
//
//   PLACED ─► ACCEPTED ─► PREPARING ─prep─► OUT_FOR_DELIVERY ─travel─► DELIVERED
//   (CANCELLED is only reachable from PLACED or ACCEPTED, via cancel_order.)
//
// Timing: the first minute always runs in REAL time (accepted after 30 s,
// preparing after 60 s). That minute is the window in which a user can cancel,
// like real food apps. Only the cooking and the ride are sped up by SIM_SPEED,
// so demos finish quickly without making cancellation impossible.
export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof LIFECYCLE)[number] | "CANCELLED";

export const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

const ACCEPT_AFTER_MS = 30_000;
const PREPARE_AFTER_MS = 60_000; // = the cancellation window

/** Milliseconds after placing when each status is reached. */
export function scheduleMs(prepMinutes: number, travelMinutes: number, speed: number): Record<(typeof LIFECYCLE)[number], number> {
  // A non-positive or non-numeric speed (bad SIM_SPEED) would make every time Infinity: run in real time instead.
  const rate = Number.isFinite(speed) && speed > 0 ? speed : 1;
  const min = (m: number) => (m * 60_000) / rate;
  // The kitchen has already spent the first minute on the order.
  const outForDelivery = PREPARE_AFTER_MS + min(Math.max(prepMinutes - 1, 0.5));
  return {
    PLACED: 0,
    ACCEPTED: ACCEPT_AFTER_MS,
    PREPARING: PREPARE_AFTER_MS,
    OUT_FOR_DELIVERY: outForDelivery,
    DELIVERED: outForDelivery + min(travelMinutes),
  };
}

export interface TimelineEntry {
  status: OrderStatus;
  at: string;
  reached: boolean;
}

export function simulate(placedAt: Date, prep: number, travel: number, now: Date, speed: number) {
  const schedule = scheduleMs(prep, travel, speed);
  const atFor = (ms: number) => new Date(placedAt.getTime() + ms);
  let status: OrderStatus = "PLACED";
  const timeline: TimelineEntry[] = LIFECYCLE.map((s) => {
    const at = atFor(schedule[s]);
    const reached = at <= now;
    if (reached) status = s;
    return { status: s, at: at.toISOString(), reached };
  });
  return { status, timeline, deliveredAt: atFor(schedule.DELIVERED) };
}
