// Address search and "what is at this pin?" for the map picker.
//
// Source: Photon (photon.komoot.io), a free OpenStreetMap geocoder with no API key. The
// browser asks our server and the server asks Photon, so Photon sees the search text or a
// map point but never who is asking, their IP or their account. Answers are cached, and a
// slow or broken geocoder returns "nothing found": the pin and the typed address still work.
import { CITY_CENTRES, nearestCity, nearestLocality } from "./cities.js";

export interface Place {
  /** Short heading, e.g. "Toit Brewpub" or "100 Feet Road". */
  title: string;
  /** The street part of an address, e.g. "100 Feet Road, Indiranagar". */
  line: string;
  /** Neighbourhood, e.g. "Indiranagar". */
  area: string;
  city: string;
  lat: number;
  lng: number;
}

interface PhotonFeature {
  properties: Record<string, string | undefined>;
  geometry: { coordinates: [number, number] };
}

const PHOTON = "https://photon.komoot.io";
const CACHE_MS = 60 * 60_000;
const CACHE_MAX = 500;
const cache = new Map<string, { at: number; value: PhotonFeature[] }>();

async function photon(path: string): Promise<PhotonFeature[]> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  try {
    const res = await fetch(`${PHOTON}${path}`, { headers: { "User-Agent": "food-ordering-demo" }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) return [];
    const data = (await res.json()) as { features?: PhotonFeature[] };
    const value = (data.features ?? []).filter((f) => Array.isArray(f?.geometry?.coordinates) && f.properties);
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!); // oldest first
    cache.set(path, { at: Date.now(), value });
    return value;
  } catch {
    return []; // not cached: the next try may work
  }
}

// Some map names are a whole address with commas; the first two parts are enough.
const clean = (s: string | undefined) => (s ?? "").replace(/\s*\([^)]*\)/g, "").split(",").slice(0, 2).join(",").replace(/\s+/g, " ").trim().slice(0, 80);
/** Joins address parts, skipping empty ones and ones already covered by an earlier part. */
const join = (parts: string[]) =>
  parts.filter((p, i) => p && !parts.slice(0, i).some((q) => q.toLowerCase().includes(p.toLowerCase()))).join(", ");

/** One geocoder result -> a place in a city Twiggy serves, or null if it is anywhere else. */
export function toPlace(f: PhotonFeature, prefer: "name" | "street"): Place | null {
  const [lng, lat] = f.geometry.coordinates;
  const city = nearestCity({ lat, lng });
  if (!city) return null;
  const p = f.properties;
  const street = [clean(p.housenumber), clean(p.street)].filter(Boolean).join(" ");
  const name = clean(p.name);
  const area = clean(p.locality) || clean(p.district) || (p.type === "district" || p.type === "locality" ? name : "") || nearestLocality(city, { lat, lng }).name;
  // Searching for "Toit" should say Toit; dropping a pin should name the street, not the nearest shop.
  const line = prefer === "name" ? join([name, street, area]) : join([street || name, area]);
  return { title: (prefer === "name" ? name || street : street || name) || area, line: line || area, area, city, lat, lng };
}

/** Places matching what the user typed, nearest to `city` first, in the six cities only. */
export async function searchPlaces(query: string, city: string): Promise<Place[]> {
  const c = CITY_CENTRES[city]!;
  const box = [c.lng - 0.3, c.lat - 0.3, c.lng + 0.3, c.lat + 0.3].map((n) => n.toFixed(3)).join(",");
  const params = new URLSearchParams({ q: query, lat: String(c.lat), lon: String(c.lng), bbox: box, limit: "8", lang: "en" });
  const seen = new Set<string>();
  return (await photon(`/api/?${params}`))
    .map((f) => toPlace(f, "name"))
    .filter((p): p is Place => p !== null && p.city === city && !seen.has(p.line) && !!seen.add(p.line))
    .slice(0, 5);
}

/** The street and area at a point, with our own area names as the fallback. */
export async function placeAt(lat: number, lng: number): Promise<Place | null> {
  const city = nearestCity({ lat, lng });
  if (!city) return null;
  // 4 decimals is ~11 m: enough for a street name, and it lets nearby pins share a cache entry.
  const found = await photon(`/reverse?${new URLSearchParams({ lat: lat.toFixed(4), lon: lng.toFixed(4), lang: "en" })}`);
  const place = found[0] && toPlace(found[0], "street");
  const area = nearestLocality(city, { lat, lng }).name;
  return { ...(place ?? { title: area, line: area, area }), city, lat, lng };
}

