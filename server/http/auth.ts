// Auth routes and the requireUser middleware shared by the REST API and /mcp.
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { phoneNeeded, DIETS, KNOWN_ALLERGENS, profileInputSchema, requireAddress, type UserProfile } from "../domain/profile.js"; import { DEMO_LOGIN } from "../db/seed.js";
import { deleteAccount } from "../domain/account.js";
import { CITIES } from "../domain/cities.js";
import { placeAt, searchPlaces } from "../domain/geo.js";
import { AuthError, createUser, issueToken, revokeToken, tokenLabel, updateProfile, userFromToken, verifyPassword } from "../domain/users.js";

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
      // error="invalid_token" tells a client its token is wrong or expired, not merely missing.
      res.status(401).set("WWW-Authenticate", `Bearer realm="twiggy"${token ? ', error="invalid_token"' : ""}`).json({ error: "Missing or invalid bearer token" });
      return;
    }
    req.user = user;
    req.token = token!;
    next();
  };
}

/**
 * A token made for an AI client ("Create MCP token", pasted into Claude Desktop or
 * Cursor) can order, but can't rewrite the user's diet and allergies or mint more
 * tokens: those stay with the person's own web login.
 */
function webOnly(db: Db) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if ((await tokenLabel(db, req.token!)) === "mcp") {
      res.status(403).json({ error: "This token is for AI clients. Change your profile or create tokens from the Twiggy website." });
      return;
    }
    next();
  };
}

const signupSchema = profileInputSchema.extend({
  email: z.string().trim().email().max(200),
  // bcrypt ignores everything after 72 bytes, so a longer password would be weaker than it looks.
  password: z.string().min(8).refine((p) => Buffer.byteLength(p) <= 72, "That password is too long. Use 72 characters or fewer."),
  name: z.string().trim().min(1).max(80),
}).superRefine(requireAddress);
const profileUpdateSchema = profileInputSchema.superRefine(requireAddress);

// The organisers' contract: {"diet", "allergens", "city", "budget"} -> {"token"}.
// Lenient on shape so a test harness never trips on formatting: city defaults to
// Bengaluru, allergens may be a comma-separated string or null, budget may be null or
// fractional. The diet is never guessed: without one there is no safe default.
const evalProfileSchema = profileInputSchema.omit({ phone: true }).extend({
  city: profileInputSchema.shape.city.default("Bengaluru"),
  allergens: z.preprocess(
    (v) => (v == null ? [] : typeof v === "string" ? v.split(/[,;/]|\band\b/).map((x) => x.trim()).filter(Boolean) : v),
    profileInputSchema.shape.allergens,
  ),
  budget: z.preprocess((v) => (v == null || v === "" ? undefined : typeof v === "number" ? Math.round(v) : v), profileInputSchema.shape.budget),
});

export function authRouter(db: Db): Router {
  const r = Router();
  const authLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Too many attempts. Wait a minute and try again." } });

  // Options for the sign-up and profile forms.
  r.get("/meta", (_req, res) => {
    const cities = Object.fromEntries(Object.entries(CITIES).map(([c, ls]) => [c, ls])); // the first entry is the centre, where the map opens
    // Fish too: the dataset has no label for it, but fish dishes say so in their names, so it can be checked.
    res.json({ cities, allergens: [...KNOWN_ALLERGENS, "fish"], diets: DIETS });
  });

  // The map picker, used before sign-up too, so no login. POST keeps addresses out of URL logs.
  const geoLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Too many address searches. Wait a minute and try again." } });
  r.post("/geo/search", geoLimiter, async (req, res) => {
    const { query, city } = z.object({ query: z.string().trim().min(3).max(100), city: profileInputSchema.shape.city }).parse(req.body);
    res.json({ places: await searchPlaces(query, city) });
  });
  r.post("/geo/reverse", geoLimiter, async (req, res) => {
    const { lat, lng } = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).parse(req.body);
    res.json({ place: await placeAt(lat, lng) }); // null: outside the cities Twiggy serves
  });

  r.post("/auth/signup", authLimiter, async (req, res) => {
    const input = signupSchema.parse(req.body);
    if (!input.phone) throw phoneNeeded();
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

  r.put("/me", requireUser(db), webOnly(db), async (req, res) => {
    // PUT replaces the profile, so allergens must be sent (an empty list is fine):
    // a body that leaves them out must not silently wipe someone's allergies.
    if (req.body && typeof req.body === "object" && !("allergens" in req.body))
      throw new z.ZodError([{ code: "custom", path: ["allergens"], message: "Required: send the full profile, including allergens ([] for none)", input: undefined }]);
    const input = profileUpdateSchema.parse(req.body);
    // Everyone shares the demo account, so it has no phone number. Anyone else keeps theirs or adds one.
    if (!(input.phone ?? req.user!.phone) && req.user!.email !== DEMO_LOGIN.email) throw phoneNeeded();
    res.json({ user: await updateProfile(db, req.user!.id, input) });
  });

  // Permanent, so it needs the person's own login and their password again.
  r.delete("/me", authLimiter, requireUser(db), webOnly(db), async (req, res) => {
    const { password } = z.object({ password: z.string().min(1, "Enter your password") }).parse(req.body ?? {});
    await deleteAccount(db, req.user!, password);
    res.json({ ok: true });
  });

  /** A separate long-lived token to paste into Claude Desktop / Cursor. */
  r.post("/me/mcp-token", requireUser(db), webOnly(db), async (req, res) => {
    res.status(201).json({ token: await issueToken(db, req.user!.id, "mcp") });
  });

  r.post("/eval/token", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Too many tokens requested. Wait a minute and try again." } }), async (req, res) => {
    const profile = evalProfileSchema.parse(req.body ?? {});
    const email = `eval+${randomBytes(6).toString("hex")}@twiggy.test`;
    const user = await createUser(db, { ...profile, name: "Eval User", email, isEval: true });
    const token = await issueToken(db, user.id, "eval");
    res.status(201).json({ token });
  });

  return r;
}

export { AuthError };
