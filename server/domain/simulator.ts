// Order-status simulator.
//
// Status is a pure function of (placed_at, prep, travel, now): no timers have
// to survive for an order to progress. That makes it correct on serverless
// hosts (where processes freeze between requests) and trivially testable.
// syncOrder() writes reached statuses to order_events when anyone reads the
// order; a background ticker (index.ts) does the same on long-running servers.
//
//   PLACED ─0.5m─► ACCEPTED ─1m─► PREPARING ─prep─► OUT_FOR_DELIVERY ─travel─► DELIVERED
//   (CANCELLED is only reachable from PLACED or ACCEPTED, via cancel_order.)
export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof LIFECYCLE)[number] | "CANCELLED";

export const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

/** Minutes after placing (at real-world speed) when each status is reached. */
export function scheduleMinutes(prepMinutes: number, travelMinutes: number): Record<(typeof LIFECYCLE)[number], number> {
  const outForDelivery = Math.max(prepMinutes, 1.5);
  return {
    PLACED: 0,
    ACCEPTED: 0.5,
    PREPARING: 1,
    OUT_FOR_DELIVERY: outForDelivery,
    DELIVERED: outForDelivery + travelMinutes,
  };
}

export interface TimelineEntry {
  status: OrderStatus;
  at: string;
  reached: boolean;
}

export function simulate(placedAt: Date, prep: number, travel: number, now: Date, speed: number) {
  const schedule = scheduleMinutes(prep, travel);
  const atFor = (minutes: number) => new Date(placedAt.getTime() + (minutes * 60_000) / speed);
  let status: OrderStatus = "PLACED";
  const timeline: TimelineEntry[] = LIFECYCLE.map((s) => {
    const at = atFor(schedule[s]);
    const reached = at <= now;
    if (reached) status = s;
    return { status: s, at: at.toISOString(), reached };
  });
  return { status, timeline, deliveredAt: atFor(schedule.DELIVERED) };
}
