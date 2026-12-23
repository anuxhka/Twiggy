// Builds the Express app. Kept separate from index.ts (which listens on a
// port) so tests and serverless hosts can create the app without a socket.
import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ZodError } from "zod";
import { isDbDown, type Db } from "./db/client.js";
import { authRouter, AuthError } from "./http/auth.js";
import { commerceRouter } from "./http/commerce.js";
import { mcpRouter } from "./http/mcp.js";
import { chatRouter } from "./http/chat.js";
import { SECURITY_HEADERS } from "./http/securityHeaders.js";
import { DomainError } from "./domain/errors.js";

/**
 * Postgres "data exception" errors (SQLSTATE class 22): a NUL byte in a string,
 * a number too big for its column. They come from bad input, not a server fault.
 */
export function isBadValueError(err: unknown): boolean {
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && /^22/.test(code);
}

/** A write for a user who no longer exists: their account was deleted while this request was running. */
export function isAccountGone(err: unknown): boolean {
  const { code, constraint } = err as { code?: unknown; constraint?: unknown };
  // cart_items points at the cart, not the user: its failure is not a deleted account.
  return code === "23503" && typeof constraint === "string" && constraint.endsWith("user_id_fkey") && constraint !== "cart_items_user_id_fkey";
}

const WEB_DIR = fileURLToPath(new URL("../public/", import.meta.url));

export function createApp(db: Db, webDir = WEB_DIR) {
  const app = express();
  app.disable("x-powered-by");
  // Behind exactly one proxy (Vercel), its X-Forwarded-For gives the client IP the rate
  // limiters key on. Reached directly, trusting that header would let anyone pick their
  // IP and dodge the login limiter, so it is off unless configured (TRUST_PROXY=1).
  const trust = process.env.TRUST_PROXY ?? (process.env.VERCEL ? "1" : "");
  app.set("trust proxy", /^\d+$/.test(trust) ? Number(trust) : trust || false);
  app.use((_req, res, next) => {
    res.set(SECURITY_HEADERS);
    next();
  });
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

  // Twiggy uses plain bearer tokens, not OAuth. MCP clients look for OAuth metadata here
  // after a 401; the web page (a 200 full of HTML) made them fail on a JSON parse error
  // instead of reporting the bad token.
  app.use("/.well-known", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // The built React app (npm run build -> public/), with SPA fallback.
  if (existsSync(webDir)) {
    // The page names the current scripts, so browsers must check for a new one on every visit.
    // It is sent from memory, not sendFile: Express would tag a file by its size and date, and
    // Vercel dates every file 2018, so a new page of the same size looked unchanged and people
    // who had visited before were kept on the old version. This way the tag is a hash of the page.
    const sendPage = async (_req: Request, res: Response) => {
      const page = await readFile(join(webDir, "index.html"));
      res.set("Cache-Control", "no-cache").type("html").send(page);
    };
    app.get(["/", "/index.html"], sendPage);
    // Script and style names change with their content, so a copy never goes out of date.
    app.use("/assets", express.static(join(webDir, "assets"), { maxAge: "1y", immutable: true, etag: false, lastModified: false }));
    // A script from an older version is a 404, not the home page pretending to be JavaScript.
    app.use("/assets", (_req, res) => void res.set("Cache-Control", "no-store").sendStatus(404));
    app.use(express.static(webDir, { maxAge: "1h", index: false, etag: false, lastModified: false }));
    app.get(/^\/(?!api|mcp).*/, sendPage);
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
    if (isAccountGone(err)) {
      res.status(401).json({ error: "This account has been deleted." });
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
    if (isDbDown(err)) {
      console.error("Database unavailable:", (err as Error).message);
      res.status(503).set("Retry-After", "5").json({ error: "Twiggy can't reach its database right now. Please try again in a moment.", code: "UNAVAILABLE" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Something went wrong on our side. Please try again." });
  });

  return app;
}
