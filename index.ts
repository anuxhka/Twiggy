// Vercel entry point. Vercel detects this default-exported Express app and runs
// it as a Function (Fluid compute). Long-running hosts use server/index.ts instead.
import express from "express";
import { config } from "./server/config.js";
import { createDb } from "./server/db/client.js";
import { migrateAndSeed, withRetry } from "./server/db/seed.js";
import { createApp } from "./server/app.js";

if (!config.databaseUrl) throw new Error("DATABASE_URL must be set on Vercel (e.g. a Neon Postgres URL).");

const db = createDb(config.databaseUrl);
// Schema + seed are checked once per cold start; API requests wait for it. A dropped
// connection is retried within a couple of seconds. If it still fails, the next request
// tries again instead of the instance failing every request until it is recycled.
let ready: Promise<void> | null = null;
const prepare = () => {
  ready ??= withRetry(() => migrateAndSeed(db)).then(
    () => undefined,
    (err: unknown) => {
      ready = null;
      throw err;
    },
  );
  return ready;
};
prepare().catch((err) => console.error("Cold-start migration failed; will retry on the next request", err));

const app = express();
// Only the API and MCP need the database; pages, scripts and images are served regardless.
app.use(["/api", "/mcp"], (_req, res, next) => {
  prepare().then(
    () => next(),
    () => res.status(503).set("Retry-After", "2").json({ error: "Starting up: the database is not reachable yet. Try again in a moment." }),
  );
});
app.use(createApp(db));

export default app;
