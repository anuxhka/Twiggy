// Creates the schema and loads the 120 restaurants and 3,000 dishes from
// data/*.json. Safe to call on every start: it only seeds an empty catalogue.
// Ids are kept exactly as in the dataset (R001, D0001...) because the
// organisers' automated tests refer to them.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { SCHEMA_SQL } from "./schema.js";
import type { Db } from "./client.js";

const DATA_DIR = fileURLToPath(new URL("../../data/", import.meta.url));

interface RawRestaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
interface RawDish {
  id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(DATA_DIR + file, "utf8")) as T;
}

/** Inserts rows in chunks of one multi-row INSERT each, to keep startup fast. */
async function insertChunked<T>(db: Db, table: string, cols: string[], rows: T[], toValues: (r: T) => unknown[]) {
  const CHUNK = 250;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const params: unknown[] = [];
    const tuples = chunk.map((row) => {
      const values = toValues(row);
      const placeholders = values.map((v) => {
        params.push(v);
        return `$${params.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });
    await db.query(`INSERT INTO ${table} (${cols.join(", ")}) VALUES ${tuples.join(", ")} ON CONFLICT (id) DO NOTHING`, params);
  }
}

export async function migrateAndSeed(db: Db): Promise<{ seeded: boolean }> {
  await db.exec(SCHEMA_SQL);
  const { rows } = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM dishes");
  if (Number(rows[0]?.n) > 0) return { seeded: false };

  const restaurants = await readJson<RawRestaurant[]>("restaurants.json");
  const dishes = await readJson<RawDish[]>("dishes.json");

  await insertChunked(db, "restaurants",
    ["id", "name", "city", "cuisine", "description", "lat", "lng", "rating", "open_hours", "is_open", "price_band"],
    restaurants,
    (r) => [r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng, r.rating, r.open_hours, r.is_open, r.price_band]);

  await insertChunked(db, "dishes",
    ["id", "restaurant_id", "name", "veg_type", "jain_friendly", "spice_level", "allergens", "price", "prep_minutes", "rating"],
    dishes,
    (d) => [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.price, d.prep_minutes, d.rating]);

  return { seeded: true };
}
