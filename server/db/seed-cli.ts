// `npm run seed`: create tables and load the dataset into DATABASE_URL (or local PGlite).
import { createDb } from "./client.js";
import { migrateAndSeed } from "./seed.js";

const db = createDb(process.env.DATABASE_URL, process.env.DATABASE_URL ? undefined : "./.pglite");
const { seeded } = await migrateAndSeed(db);
const counts = await db.query<{ r: string; d: string }>(
  "SELECT (SELECT count(*) FROM restaurants)::text AS r, (SELECT count(*) FROM dishes)::text AS d",
);
console.log(seeded ? "Seeded." : "Already seeded.", counts.rows[0]);
await db.close();
