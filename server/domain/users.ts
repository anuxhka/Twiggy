// Users and bearer tokens.
//
// Tokens are opaque random strings ("tg_" + 32 random bytes). We store only
// their SHA-256 hash, so they can be revoked and a database leak does not leak
// working tokens. The same token authenticates the web app and the /mcp endpoint.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Db, Queryable } from "../db/client.js";
import { lockCart } from "./cart.js";
import { config } from "../config.js";
import { resolveAddress, storedAllergens, type ProfileInput, type UserProfile, type Diet } from "./profile.js";

interface UserRow {
  id: string; email: string; name: string; phone: string; diet: Diet; allergens: string[]; budget: number;
  city: string; locality: string; address_line: string; address_flat: string; lat: number; lng: number; is_eval: boolean;
  password_hash?: string | null;
}

const USER_COLUMNS = "u.id, u.email, u.name, u.phone, u.diet, u.allergens, u.budget, u.city, u.locality, u.address_line, u.address_flat, u.lat, u.lng, u.is_eval";

export function toProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    phone: row.phone,
    diet: row.diet,
    allergens: storedAllergens(row.allergens),
    budget: row.budget,
    city: row.city,
    address: { line: row.address_line, flat: row.address_flat, locality: row.locality, lat: row.lat, lng: row.lng },
    isEval: row.is_eval,
  };
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export class AuthError extends Error {
  constructor(message: string, readonly status = 401) {
    super(message);
  }
}

export async function createUser(
  db: Queryable,
  input: ProfileInput & { email: string; password?: string; isEval?: boolean },
): Promise<UserProfile> {
  const id = randomUUID();
  const address = resolveAddress(input);
  const passwordHash = input.password ? await bcrypt.hash(input.password, 10) : null;
  try {
    const { rows } = await db.query<UserRow>(
      `INSERT INTO users AS u (id, email, password_hash, name, diet, allergens, budget, city, locality, address_line, lat, lng, is_eval, address_flat, phone)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING ${USER_COLUMNS}`,
      [id, input.email.trim().toLowerCase(), passwordHash, input.name ?? input.email.split("@")[0], input.diet, input.allergens,
        input.budget, input.city, address.locality, address.line, address.lat, address.lng, input.isEval ?? false, address.flat, input.phone ?? ""],
    );
    return toProfile(rows[0]!);
  } catch (err) {
    if ((err as { code?: string }).code === "23505") throw new AuthError("An account with this email already exists", 409);
    throw err;
  }
}

/** A well-formed hash of a thrown-away random password: bcrypt skips the work on a malformed one, which would answer faster. */
export const NO_USER_HASH = "$2b$10$sUFdkLk2zxVcD8X9e1W/WOsIZxyadwiIudtkyZHQNQG45AqV1TlRG";

export async function verifyPassword(db: Queryable, email: string, password: string): Promise<UserProfile> {
  const { rows } = await db.query<UserRow>(
    `SELECT ${USER_COLUMNS}, u.password_hash FROM users u WHERE u.email = $1`,
    [email.trim().toLowerCase()],
  );
  const row = rows[0];
  // Compare even when the user is missing so timing does not reveal which emails exist.
  const ok = await bcrypt.compare(password, row?.password_hash ?? NO_USER_HASH);
  if (!row || !row.password_hash || !ok) throw new AuthError("Wrong email or password");
  return toProfile(row);
}

export async function issueToken(db: Queryable, userId: string, label: string): Promise<string> {
  const token = `tg_${randomBytes(32).toString("base64url")}`;
  await db.query(
    `INSERT INTO auth_tokens (token_hash, user_id, label, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(days => $4))`,
    [hashToken(token), userId, label, config.tokenTtlDays],
  );
  return token;
}

/** Returns the token's user, or null if the token is unknown, revoked or expired. */
export async function userFromToken(db: Queryable, token: string): Promise<UserProfile | null> {
  const { rows } = await db.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM auth_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now()`,
    [hashToken(token)],
  );
  return rows[0] ? toProfile(rows[0]) : null;
}

/** The label a token was issued with ("web", "mcp", "eval"), or null if unknown. */
export async function tokenLabel(db: Queryable, token: string): Promise<string | null> {
  const { rows } = await db.query<{ label: string }>("SELECT label FROM auth_tokens WHERE token_hash = $1", [hashToken(token)]);
  return rows[0]?.label ?? null;
}

export async function revokeToken(db: Queryable, token: string): Promise<void> {
  await db.query("UPDATE auth_tokens SET revoked_at = now() WHERE token_hash = $1", [hashToken(token)]);
}

export async function updateProfile(db: Db, userId: string, input: ProfileInput): Promise<UserProfile> {
  const address = resolveAddress(input);
  return db.tx(async (tx) => {
  await lockCart(tx, userId); // the cart is emptied below; no add may slip in between
  const { rows } = await tx.query<UserRow>(
    `UPDATE users AS u SET name = COALESCE($2, u.name), diet = $3, allergens = $4, budget = $5, city = $6,
       locality = $7, address_line = $8, lat = $9, lng = $10, address_flat = $11, phone = COALESCE($12, u.phone)
     WHERE u.id = $1 RETURNING ${USER_COLUMNS}`,
    [userId, input.name ?? null, input.diet, input.allergens, input.budget, input.city,
      address.locality, address.line, address.lat, address.lng, address.flat, input.phone ?? null],
  );
  // Dishes from the old city can no longer be delivered: take them out. (The cart row
  // itself stays: deleting it pulled the rug from under an add_to_cart running alongside.)
  await tx.query(
    "DELETE FROM cart_items WHERE user_id = $1 AND dish_id IN (SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city <> $2)",
    [userId, input.city],
  );
  return toProfile(rows[0]!);
  });
}
