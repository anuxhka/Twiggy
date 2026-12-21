// Builds the Express app. Kept separate from index.ts (which listens on a
// port) so tests and serverless hosts can create the app without a socket.
import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ZodError } from "zod";
import type { Db } from "./db/client.js";
import { authRouter, AuthError } from "./http/auth.js";
import { commerceRouter } from "./http/commerce.js";
import { mcpRouter } from "./http/mcp.js";
import { chatRouter } from "./http/chat.js";
import { DomainError } from "./domain/errors.js";

export function createApp(db: Db) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api", authRouter(db));
  app.use("/api", chatRouter(db));
  app.use("/api", commerceRouter(db));
  app.use(mcpRouter(db));

  // The built React app (npm run build -> public/), with SPA fallback.
  // On Vercel the CDN serves public/ before requests reach Express.
  const webDir = fileURLToPath(new URL("../public/", import.meta.url));
  if (existsSync(webDir)) {
    app.use(express.static(webDir, { maxAge: "1h", index: false }));
    app.get(/^\/(?!api|mcp).*/, (_req, res) => res.sendFile("index.html", { root: webDir }));
  }

  // One error handler turns known errors into clean JSON responses.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: "Invalid input", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
      return;
    }
    if (err instanceof DomainError) {
      res.status(err.status).json(err.toJSON());
      return;
    }
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: (err as Error).message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Internal error" });
  });

  return app;
}
