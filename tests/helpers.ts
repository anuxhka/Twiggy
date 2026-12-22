import { randomBytes } from "node:crypto";
import { createDb, type Db } from "../server/db/client.js";
import { migrateAndSeed } from "../server/db/seed.js";
import { createUser } from "../server/domain/users.js";
import { profileInputSchema, type UserProfile } from "../server/domain/profile.js";

/** A fresh in-memory Postgres with the full dataset loaded. */
export async function testDb(): Promise<Db> {
  const db = createDb(undefined, undefined);
  await migrateAndSeed(db);
  return db;
}

export async function testUser(db: Db, profile: { diet: string; allergens?: string[]; city?: string; budget?: number }): Promise<UserProfile> {
  const input = profileInputSchema.parse({ city: "Bengaluru", ...profile });
  return createUser(db, { ...input, email: `t+${randomBytes(4).toString("hex")}@twiggy.test`, isEval: true });
}
