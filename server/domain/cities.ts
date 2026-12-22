// Twiggy delivers in six cities. People drop a pin on the map; the named localities here are
// the fallback for profiles without one (the eval endpoint) and for when the geocoder is down.
import { haversineKm, type Point } from "./eta.js";

export interface Locality {
  name: string;
  lat: number;
  lng: number;
}

export const CITIES: Record<string, Locality[]> = {
  Bengaluru: [
    { name: "City Centre", lat: 12.968, lng: 77.5871 },
    { name: "Indiranagar", lat: 12.9784, lng: 77.6408 },
    { name: "Koramangala", lat: 12.9352, lng: 77.6245 },
    { name: "Jayanagar", lat: 12.925, lng: 77.5938 },
    { name: "Malleshwaram", lat: 13.0035, lng: 77.571 },
  ],
  Mumbai: [
    { name: "City Centre", lat: 19.059, lng: 72.8782 },
    { name: "Bandra West", lat: 19.0596, lng: 72.8295 },
    { name: "Andheri East", lat: 19.1136, lng: 72.8697 },
    { name: "Powai", lat: 19.1176, lng: 72.906 },
    { name: "Dadar", lat: 19.0178, lng: 72.8478 },
  ],
  Delhi: [
    { name: "City Centre", lat: 28.6225, lng: 77.2146 },
    { name: "Connaught Place", lat: 28.6315, lng: 77.2167 },
    { name: "Hauz Khas", lat: 28.5494, lng: 77.2001 },
    { name: "Karol Bagh", lat: 28.6514, lng: 77.1907 },
    { name: "Lajpat Nagar", lat: 28.5677, lng: 77.2433 },
  ],
  Hyderabad: [
    { name: "City Centre", lat: 17.3892, lng: 78.4804 },
    { name: "Banjara Hills", lat: 17.4156, lng: 78.4347 },
    { name: "Secunderabad", lat: 17.4399, lng: 78.4983 },
    { name: "Charminar", lat: 17.3616, lng: 78.4747 },
    { name: "Ameerpet", lat: 17.4375, lng: 78.4483 },
  ],
  Chennai: [
    { name: "City Centre", lat: 13.0689, lng: 80.2747 },
    { name: "T. Nagar", lat: 13.0418, lng: 80.2341 },
    { name: "Mylapore", lat: 13.0339, lng: 80.2619 },
    { name: "Anna Nagar", lat: 13.085, lng: 80.2101 },
    { name: "Egmore", lat: 13.0732, lng: 80.2609 },
  ],
  Pune: [
    { name: "City Centre", lat: 18.5116, lng: 73.8745 },
    { name: "Koregaon Park", lat: 18.5362, lng: 73.894 },
    { name: "Kothrud", lat: 18.5074, lng: 73.8077 },
    { name: "Viman Nagar", lat: 18.5679, lng: 73.9143 },
    { name: "Shivajinagar", lat: 18.5308, lng: 73.8475 },
  ],
};

export const CITY_NAMES = Object.keys(CITIES);

/** Twiggy delivers up to this far from a city's centre. */
export const DELIVERY_RADIUS_KM = 25;
export const CITY_CENTRES: Record<string, Point> = Object.fromEntries(CITY_NAMES.map((c) => [c, { lat: CITIES[c]![0]!.lat, lng: CITIES[c]![0]!.lng }]));

const nearest = <T>(items: T[], at: (i: T) => Point, p: Point): { item: T; km: number } =>
  items.map((item) => ({ item, km: haversineKm(at(item), p) })).reduce((a, b) => (b.km < a.km ? b : a));

/** The city a point can be delivered to, or null if Twiggy doesn't reach it. */
export function nearestCity(p: Point): string | null {
  const { item, km } = nearest(CITY_NAMES, (c) => CITY_CENTRES[c]!, p);
  return km <= DELIVERY_RADIUS_KM ? item : null;
}

export function nearestLocality(city: string, p: Point): Locality {
  return nearest(CITIES[city]!, (l) => l, p).item;
}

/** Accepts "bangalore", "BENGALURU", "Bombay"... and returns the canonical name, or null. */
export function normalizeCity(input: string): string | null {
  const key = input.trim().toLowerCase();
  // __proto__: null = no inherited keys, so a city called "constructor" finds nothing.
  const aliases: Record<string, string> = { __proto__: null as never, bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai", poona: "Pune" };
  if (aliases[key]) return aliases[key];
  return CITY_NAMES.find((c) => c.toLowerCase() === key) ?? null;
}

export function findLocality(city: string, name?: string): Locality {
  const list = CITIES[city]!;
  return list.find((l) => l.name.toLowerCase() === name?.trim().toLowerCase()) ?? list[0]!;
}
