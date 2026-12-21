// Delivery ETA = prep time + travel time from restaurant to the user's address.
//
// Travel: straight-line (haversine) distance, times a road factor because
// roads are not straight, at an average city riding speed, plus a fixed
// pickup/handover allowance. Simple, explainable, and monotonic in distance.
export const ROAD_FACTOR = 1.3;
export const AVG_SPEED_KMPH = 24;
export const HANDOVER_MINUTES = 3;

export interface Point {
  lat: number;
  lng: number;
}

export function haversineKm(a: Point, b: Point): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(from: Point, to: Point): number {
  const roadKm = haversineKm(from, to) * ROAD_FACTOR;
  return Math.ceil((roadKm / AVG_SPEED_KMPH) * 60) + HANDOVER_MINUTES;
}

/** ETA for one dish, or for a cart (the slowest dish decides when the bag is ready). */
export function etaMinutes(prepMinutes: number, from: Point, to: Point): number {
  return prepMinutes + travelMinutes(from, to);
}
