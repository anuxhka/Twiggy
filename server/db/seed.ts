// Creates the schema and loads the 120 restaurants and 3,000 dishes from
// data/*.json. Safe to call on every start: it only seeds an empty catalogue.
// Ids are kept exactly as in the dataset (R001, D0001...) because the
// organisers' automated tests refer to them.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { SCHEMA_SQL } from "./schema.js";
import type { Db, Queryable } from "./client.js";
import { createUser } from "../domain/users.js";

// require() with literal paths lets serverless bundlers (Vercel) see and ship the data files.
const require = createRequire(import.meta.url);

interface RawRestaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
interface RawDish {
  id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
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

export const DEMO_LOGIN = { email: "demo@twiggy.app", password: "genie-demo-2026" };

/** A demo account for judges and the README: vegetarian, allergic to peanuts, in Bengaluru. */
async function ensureDemoUser(db: Db) {
  const { rows } = await db.query("SELECT 1 FROM users WHERE email = $1", [DEMO_LOGIN.email]);
  if (rows.length) return;
  try {
    await createUser(db, {
      ...DEMO_LOGIN, name: "Demo User", diet: "veg", allergens: ["peanut"], city: "Bengaluru",
      budget: 500, locality: "Indiranagar", address_line: "12th Main, Indiranagar",
    });
  } catch (err) {
    // Two cold starts at once: the other one created it between our check and insert.
    if ((err as { status?: number }).status !== 409) throw err;
  }
}

// The schema's own fingerprint is its version, so any edit to schema.ts is picked up.
const SCHEMA_VERSION = createHash("sha256").update(SCHEMA_SQL).digest("hex").slice(0, 16);
const MIGRATION_LOCK = 7_272_741; // any fixed number; only migrations use it

async function schemaIsCurrent(q: Queryable, version: string): Promise<boolean> {
  const { rows } = await q.query<{ ok: boolean }>("SELECT to_regclass('schema_versions') IS NOT NULL AS ok");
  if (!rows[0]?.ok) return false;
  return (await q.query("SELECT 1 FROM schema_versions WHERE version = $1", [version])).rows.length > 0;
}

/**
 * Applies schema.ts only when this database hasn't had this version yet. Running it on
 * every cold start is not harmless: ALTER TABLE takes exclusive locks even when it changes
 * nothing, and serverless instances starting together deadlocked each other. Now a normal
 * start is one read with no locks, and a real change is applied by one instance while the
 * others wait on the advisory lock, then see it is done.
 */
export async function migrate(db: Db, sql = SCHEMA_SQL, version = SCHEMA_VERSION): Promise<boolean> {
  if (await schemaIsCurrent(db, version)) return false;
  return db.tx(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    if (await schemaIsCurrent(tx, version)) return false;
    await tx.exec(sql);
    await tx.exec("CREATE TABLE IF NOT EXISTS schema_versions (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
    await tx.query("INSERT INTO schema_versions (version) VALUES ($1) ON CONFLICT DO NOTHING", [version]);
    return true;
  });
}

/** Runs start-up work again after a short wait if it fails: one dropped connection shouldn't fail a request. */
export async function withRetry<T>(work: () => Promise<T>, waitsMs = [200, 500, 1200]): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await work();
    } catch (err) {
      if (i >= waitsMs.length) throw err;
      console.warn(`Start-up attempt ${i + 1} failed, retrying: ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, waitsMs[i]));
    }
  }
}

export async function migrateAndSeed(db: Db): Promise<{ seeded: boolean }> {
  await migrate(db);
  await ensureDemoUser(db);
  const restaurants = require("../../data/restaurants.json") as RawRestaurant[];
  const dishes = require("../../data/dishes.json") as RawDish[];
  // Seed when the catalogue is missing or incomplete (a cold start that timed out
  // mid-seed). The inserts skip rows that already exist, so re-running is safe.
  const { rows } = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM dishes");
  if (Number(rows[0]?.n) >= dishes.length) return { seeded: false };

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
