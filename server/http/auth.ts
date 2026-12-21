// Auth routes and the requireUser middleware shared by the REST API and /mcp.
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { DIETS, KNOWN_ALLERGENS, profileInputSchema, type UserProfile } from "../domain/profile.js";
import { CITIES } from "../domain/cities.js";
import { AuthError, createUser, issueToken, revokeToken, updateProfile, userFromToken, verifyPassword } from "../domain/users.js";

declare module "express-serve-static-core" {
  interface Request {
    user?: UserProfile;
    token?: string;
  }
}

export function bearerToken(req: Request): string | null {
  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

export function requireUser(db: Db) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = bearerToken(req);
    const user = token ? await userFromToken(db, token) : null;
    if (!user) {
      res.status(401).set("WWW-Authenticate", 'Bearer realm="twiggy"').json({ error: "Missing or invalid bearer token" });
      return;
    }
    req.user = user;
    req.token = token!;
    next();
  };
}

const signupSchema = profileInputSchema.extend({
  email: z.string().trim().email().max(200),
  password: z.string().min(8).max(200),
  name: z.string().trim().min(1).max(80),
});

// The organisers' contract: {"diet", "allergens", "city", "budget"} -> {"token"}.
// Lenient on omissions (city defaults to Bengaluru) so a test harness never trips on a missing field.
const evalProfileSchema = profileInputSchema.extend({ city: profileInputSchema.shape.city.default("Bengaluru") });

export function authRouter(db: Db): Router {
  const r = Router();
  const authLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false });

  // Options for the sign-up and profile forms.
  r.get("/meta", (_req, res) => {
    const cities = Object.fromEntries(Object.entries(CITIES).map(([c, ls]) => [c, ls.map((l) => ({ name: l.name }))]));
    res.json({ cities, allergens: KNOWN_ALLERGENS, diets: DIETS });
  });

  r.post("/auth/signup", authLimiter, async (req, res) => {
    const input = signupSchema.parse(req.body);
    const user = await createUser(db, input);
    const token = await issueToken(db, user.id, "web");
    res.status(201).json({ token, user });
  });

  r.post("/auth/login", authLimiter, async (req, res) => {
    const { email, password } = z.object({ email: z.string(), password: z.string() }).parse(req.body);
    const user = await verifyPassword(db, email, password);
    const token = await issueToken(db, user.id, "web");
    res.json({ token, user });
  });

  r.post("/auth/logout", requireUser(db), async (req, res) => {
    await revokeToken(db, req.token!);
    res.json({ ok: true });
  });

  r.get("/me", requireUser(db), (req, res) => {
    res.json({ user: req.user });
  });

  r.put("/me", requireUser(db), async (req, res) => {
    const input = profileInputSchema.parse(req.body);
    res.json({ user: await updateProfile(db, req.user!.id, input) });
  });

  /** A separate long-lived token to paste into Claude Desktop / Cursor. */
  r.post("/me/mcp-token", requireUser(db), async (req, res) => {
    res.status(201).json({ token: await issueToken(db, req.user!.id, "mcp") });
  });

  r.post("/eval/token", rateLimit({ windowMs: 60_000, limit: 120 }), async (req, res) => {
    const profile = evalProfileSchema.parse(req.body ?? {});
    const email = `eval+${randomBytes(6).toString("hex")}@twiggy.test`;
    const user = await createUser(db, { ...profile, name: "Eval User", email, isEval: true });
    const token = await issueToken(db, user.id, "eval");
    res.status(201).json({ token });
  });

  return r;
}

export { AuthError };
