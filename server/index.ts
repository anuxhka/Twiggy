// Entry point for a long-running server (local dev, Render, Railway, Docker).
import { config } from "./config.js";
import { createDb } from "./db/client.js";
import { migrateAndSeed } from "./db/seed.js";
import { createApp } from "./app.js";

const db = createDb(config.databaseUrl, config.databaseUrl ? undefined : "./.pglite");
const { seeded } = await migrateAndSeed(db);
if (seeded) console.log("Seeded catalogue from data/*.json");

const app = createApp(db);
app.listen(config.port, () => {
  console.log(`Twiggy listening on http://localhost:${config.port}`);
});
