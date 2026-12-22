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

/**
 * Postgres "data exception" errors (SQLSTATE class 22): a NUL byte in a string,
 * a number too big for its column. They come from bad input, not a server fault.
 */
export function isBadValueError(err: unknown): boolean {
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && /^22/.test(code);
}

export function createApp(db: Db) {
  const app = express();
  app.disable("x-powered-by");
  // Behind exactly one proxy (Vercel), its X-Forwarded-For gives the client IP the rate
  // limiters key on. Reached directly, trusting that header would let anyone pick their
  // IP and dodge the login limiter, so it is off unless configured (TRUST_PROXY=1).
  const trust = process.env.TRUST_PROXY ?? (process.env.VERCEL ? "1" : "");
  app.set("trust proxy", /^\d+$/.test(trust) ? Number(trust) : trust || false);
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api", authRouter(db));
  app.use("/api", chatRouter(db));
  app.use("/api", commerceRouter(db));
  app.use(mcpRouter(db));
  // Unknown API paths get a JSON 404, not the HTML page Express sends by default.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // The built React app (npm run build -> public/), with SPA fallback.
  // On Vercel the CDN serves public/ before requests reach Express.
  const webDir = fileURLToPath(new URL("../public/", import.meta.url));
  if (existsSync(webDir)) {
    app.use(express.static(webDir, { maxAge: "1h", index: false }));
    app.get(/^\/(?!api|mcp).*/, (_req, res) => res.sendFile("index.html", { root: webDir }));
  }

  // One error handler turns known errors into clean JSON responses.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    // /mcp speaks JSON-RPC, so a body that isn't JSON gets a JSON-RPC parse error.
    if (req.path.startsWith("/mcp") && (err as { type?: string }).type === "entity.parse.failed") {
      res.status(400).json({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error: the body is not valid JSON" }, id: null });
      return;
    }
    if (isBadValueError(err)) {
      res.status(400).json({ error: "Invalid input: a value has characters or a size the server cannot store" });
      return;
    }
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
