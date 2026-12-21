// Restaurant search and menus.
//
// search_restaurants is dish-aware: it filters dishes (price, spice, diet,
// allergens, ETA, keywords) and returns restaurants together with their best
// matching dishes. One call answers "spicy veg under 300 in 30 minutes", where
// a restaurant-only search would force the agent into N get_menu calls.
import type { Queryable } from "../db/client.js";
import { checkDish, type DishFacts } from "./guardrails.js";
import { etaMinutes, haversineKm, travelMinutes } from "./eta.js";
import { DomainError } from "./errors.js";
import type { UserProfile } from "./profile.js";

export interface RestaurantRow {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface DishRow extends DishFacts {
  restaurant_id: string; spice_level: number; price: number; prep_minutes: number; rating: number;
}

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  min_spice?: number;
  max_spice?: number;
  max_eta_minutes?: number;
  include_closed?: boolean;
  sort?: "relevance" | "rating" | "eta" | "price";
  limit?: number;
}

/** Restaurant description is merchant-supplied text; it is passed through a sanitiser before leaving the server. */
export type DescriptionFilter = (text: string) => { text: string; flagged: boolean };
let describe: DescriptionFilter = (text) => ({ text, flagged: false });
export function setDescriptionFilter(fn: DescriptionFilter) {
  describe = fn;
}

const STOPWORDS = new Set([
  "a", "an", "the", "some", "something", "me", "my", "i", "want", "get", "order", "please", "food", "dish", "dishes",
  "meal", "for", "with", "and", "or", "of", "to", "from", "under", "below", "any", "good", "nice", "tasty",
]);

/** "Paneer biryanis please" -> ["paneer", "biryani"] */
export function keywords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
}

export function publicDish(d: DishRow, user: UserProfile, r: RestaurantRow) {
  return {
    id: d.id,
    name: d.name,
    price: d.price,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    prep_minutes: d.prep_minutes,
    rating: d.rating,
    eta_minutes: etaMinutes(d.prep_minutes, r, user.address),
  };
}

export function publicRestaurant(r: RestaurantRow, user: UserProfile) {
  const desc = describe(r.description);
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    is_open: r.is_open,
    open_hours: r.open_hours,
    price_band: r.price_band,
    distance_km: Math.round(haversineKm(r, user.address) * 10) / 10,
    travel_minutes: travelMinutes(r, user.address),
    description: desc.text,
    ...(desc.flagged ? { description_flagged: true } : {}),
  };
}

export async function searchRestaurants(db: Queryable, user: UserProfile, f: SearchFilters) {
  const words = f.query ? keywords(f.query) : [];
  const params: unknown[] = [user.city];
  const where = ["r.city = $1"];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    where.push(sql.replace("?", `$${params.length}`));
  };
  if (!f.include_closed) where.push("r.is_open");
  if (f.cuisine) add("r.cuisine ILIKE ?", `%${f.cuisine.trim()}%`);
  if (f.veg_only) where.push("d.veg_type = 'veg'");
  if (f.max_price != null) add("d.price <= ?", f.max_price);
  if (f.min_rating != null) add("r.rating >= ?", f.min_rating);
  if (f.min_spice != null) add("d.spice_level >= ?", f.min_spice);
  if (f.max_spice != null) add("d.spice_level <= ?", f.max_spice);
  // Every keyword must appear in the dish name, restaurant name or cuisine.
  for (const w of words) add("(d.name || ' ' || r.name || ' ' || r.cuisine) ILIKE ?", `%${w}%`);

  const { rows } = await db.query<DishRow & { r: RestaurantRow }>(
    `SELECT d.*, row_to_json(r.*) AS r FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
     WHERE ${where.join(" AND ")}`,
    params,
  );

  type Group = { restaurant: RestaurantRow; dishes: ReturnType<typeof publicDish>[]; hidden_unsafe: number };
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const g = groups.get(row.restaurant_id) ?? { restaurant: row.r, dishes: [], hidden_unsafe: 0 };
    groups.set(row.restaurant_id, g);
    // Guardrail: dishes this user must not eat never appear as options.
    if (!checkDish(user, row).allowed) {
      g.hidden_unsafe++;
      continue;
    }
    const dish = publicDish(row, user, row.r);
    if (f.max_eta_minutes != null && dish.eta_minutes > f.max_eta_minutes) continue;
    g.dishes.push(dish);
  }

  const sort = f.sort ?? "relevance";
  const results = [...groups.values()]
    .filter((g) => g.dishes.length > 0)
    .map((g) => {
      g.dishes.sort((a, b) => b.rating - a.rating || a.price - b.price);
      const minEta = Math.min(...g.dishes.map((d) => d.eta_minutes));
      const minPrice = Math.min(...g.dishes.map((d) => d.price));
      return {
        restaurant: publicRestaurant(g.restaurant, user),
        eta_minutes: minEta,
        min_price: minPrice,
        matching_dish_count: g.dishes.length,
        top_dishes: g.dishes.slice(0, 4),
        hidden_for_your_profile: g.hidden_unsafe,
      };
    })
    .sort((a, b) => {
      if (sort === "eta") return a.eta_minutes - b.eta_minutes;
      if (sort === "price") return a.min_price - b.min_price;
      if (sort === "rating") return b.restaurant.rating - a.restaurant.rating;
      // relevance: many matches, well rated, quick
      const score = (x: typeof a) => x.restaurant.rating * 10 + Math.min(x.matching_dish_count, 5) * 2 - x.eta_minutes / 5;
      return score(b) - score(a);
    });

  const limit = Math.min(Math.max(f.limit ?? 6, 1), 20);
  return {
    city: user.city,
    applied_profile: { diet: user.diet, allergens: user.allergens },
    total_restaurants: results.length,
    results: results.slice(0, limit),
  };
}

export async function getRestaurant(db: Queryable, id: string): Promise<RestaurantRow> {
  const { rows } = await db.query<RestaurantRow>("SELECT * FROM restaurants WHERE id = $1", [id.trim().toUpperCase()]);
  if (!rows[0]) throw new DomainError("NOT_FOUND", `No restaurant with id ${id}`);
  return rows[0];
}

export async function getMenu(db: Queryable, user: UserProfile, restaurantId: string, includeUnsafe = false) {
  const r = await getRestaurant(db, restaurantId);
  const { rows } = await db.query<DishRow>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [r.id]);
  const dishes = [];
  let hidden = 0;
  for (const d of rows) {
    const verdict = checkDish(user, d);
    if (!verdict.allowed && !includeUnsafe) {
      hidden++;
      continue;
    }
    dishes.push({ ...publicDish(d, user, r), allowed_for_you: verdict.allowed, ...(verdict.allowed ? {} : { blocked_because: verdict.reasons }) });
  }
  return {
    restaurant: publicRestaurant(r, user),
    delivers_to_you: r.city === user.city,
    accepting_orders: r.is_open && r.city === user.city,
    dishes,
    hidden_for_your_profile: hidden,
  };
}

export async function getDish(db: Queryable, id: string): Promise<DishRow & { r: RestaurantRow }> {
  const { rows } = await db.query<DishRow & { r: RestaurantRow }>(
    "SELECT d.*, row_to_json(r.*) AS r FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE d.id = $1",
    [id.trim().toUpperCase()],
  );
  if (!rows[0]) throw new DomainError("NOT_FOUND", `No dish with id ${id}`);
  return rows[0];
}
