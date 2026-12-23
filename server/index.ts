// Entry point for a long-running server (local dev, Render, Railway, Docker).
import { config } from "./config.js";
import { createDb } from "./db/client.js";
import { migrateAndSeed } from "./db/seed.js";
import { createApp } from "./app.js";
import { advanceActiveOrders } from "./domain/orders.js";

const db = createDb(config.databaseUrl, config.databaseUrl ? undefined : "./.pglite");
const { seeded } = await migrateAndSeed(db);
if (seeded) console.log("Seeded catalogue from data/*.json");

// Order simulator ticker. Status is also brought up to date on every read,
// so this is only needed for the stored status to move while nobody looks.
setInterval(() => advanceActiveOrders(db).catch((e) => console.error("ticker", e)), 5000).unref();

const app = createApp(db);
app.listen(config.port, (err?: Error) => {
  // Express 5 passes listen errors (e.g. port already in use) here instead of throwing.
  if (err) {
    console.error(`Could not start on port ${config.port}: ${err.message}`);
    process.exit(1);
  }
  console.log(`Twiggy listening on http://localhost:${config.port}`);
});
