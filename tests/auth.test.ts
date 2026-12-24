// Sign-up, log-in and log-out over real HTTP: the routes the web app's auth screen calls.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import type { Db } from "../server/db/client.js";
import { testDb } from "./helpers.js";

let db: Db;
let server: Server;
let base: string;

beforeAll(async () => {
  db = await testDb();
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await db.close();
});

async function call(method: string, path: string, body?: object, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

const PASSWORD = "test-only-password-1";
const signup = (overrides: object = {}) =>
  call("POST", "/api/auth/signup", {
    name: "Asha",
    email: "asha@twiggy.test",
    password: PASSWORD,
    diet: "jain",
    allergens: ["Dairy", "cashew"],
    city: "Mumbai",
    locality: "Bandra West",
    address_line: "12 Test Lane",
    budget: 400,
    ...overrides,
  });

describe("sign-up", () => {
  it("creates the account, normalises the profile and returns a working token", async () => {
    const res = await signup();
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^tg_/);
    expect(res.body.user).toMatchObject({
      email: "asha@twiggy.test",
      diet: "jain",
      allergens: ["dairy", "tree_nut"], // "Dairy" lower-cased, "cashew" mapped to its allergen group
      city: "Mumbai",
      budget: 400,
      address: { line: "12 Test Lane", locality: "Bandra West" },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);

    const me = await call("GET", "/api/me", undefined, res.body.token);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("asha@twiggy.test");
  });

  it("rejects a second account with the same email, whatever the capitals", async () => {
    for (const email of ["asha@twiggy.test", "ASHA@Twiggy.test"]) {
      const res = await signup({ email });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/already exists/);
    }
  });

  it.each([
    ["password", { password: "1234567" }],
    ["email", { email: "not-an-email" }],
    ["city", { city: "Gotham" }],
    ["diet", { diet: "keto" }],
    ["budget", { budget: -50 }],
  ])("rejects a bad %s and names the field", async (field, overrides) => {
    const res = await signup({ email: `bad-${field}@twiggy.test`, ...overrides });
    expect(res.status).toBe(400);
    expect(res.body.issues.map((i: { path: string }) => i.path)).toContain(field);
  });

  it("falls back to the city's own area when the locality belongs to another city", async () => {
    const res = await signup({ email: "wrong-area@twiggy.test", locality: "Indiranagar" });
    expect(res.status).toBe(201);
    expect(res.body.user.city).toBe("Mumbai");
    expect(res.body.user.address.locality).not.toBe("Indiranagar");
  });
});

describe("log-in and log-out", () => {
  it("logs in with any capitals in the email", async () => {
    const res = await call("POST", "/api/auth/login", { email: " Asha@Twiggy.TEST ", password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^tg_/);
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const wrongPassword = await call("POST", "/api/auth/login", { email: "asha@twiggy.test", password: "not-the-password" });
    const unknownEmail = await call("POST", "/api/auth/login", { email: "nobody@twiggy.test", password: PASSWORD });
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body.error).toBe(unknownEmail.body.error);
  });

  it("revokes the token on log-out", async () => {
    const { body } = await call("POST", "/api/auth/login", { email: "asha@twiggy.test", password: PASSWORD });
    expect((await call("GET", "/api/me", undefined, body.token)).status).toBe(200);
    expect((await call("POST", "/api/auth/logout", undefined, body.token)).status).toBe(200);
    expect((await call("GET", "/api/me", undefined, body.token)).status).toBe(401);
  });
});

describe("very long passwords", () => {
  // bcrypt only reads the first 72 bytes: a longer one could be opened with a different ending.
  it("refuses one over 72 bytes, counted in bytes, not letters", async () => {
    const long = await signup({ email: "long1@twiggy.test", password: "a".repeat(73) });
    expect(long.status).toBe(400);
    expect(JSON.stringify(long.body)).toMatch(/too long/i);
    expect((await signup({ email: "long2@twiggy.test", password: "\u0905".repeat(25) })).status).toBe(400); // 25 Hindi letters = 75 bytes
  });

  it("accepts exactly 72 bytes, and every one of them counts", async () => {
    const password = "a".repeat(71) + "b";
    expect((await signup({ email: "long3@twiggy.test", password })).status).toBe(201);
    const login = (pw: string) => call("POST", "/api/auth/login", { email: "long3@twiggy.test", password: pw });
    expect((await login(password)).status).toBe(200);
    expect((await login("a".repeat(71) + "c")).status).toBe(401);
  });
});
