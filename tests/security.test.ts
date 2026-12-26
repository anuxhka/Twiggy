// The release security check, kept as tests: two accounts can't reach each other's data,
// logins don't reveal which emails exist, and browser protections are on everywhere.
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import { NO_USER_HASH } from "../server/domain/users.js";
import { SECURITY_HEADERS } from "../server/http/securityHeaders.js";
import { testDb } from "./helpers.js";

let base = "", server: Server, alice = "", bob = "", signedUp: any;
const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const res = await fetch(base + path, {
    method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
const signup = (name: string, extra = {}) => call("POST", "/api/auth/signup", undefined, {
  phone: "9876543210",
  name, email: `${name}@security.test`, password: "test-only-password-1", diet: "nonveg", allergens: [], city: "Bengaluru", budget: 2000,
  address_line: "12th Main, Indiranagar", address_flat: "Flat 9Z", lat: 12.97, lng: 77.64, ...extra,
});
beforeAll(async () => {
  server = createApp(await testDb()).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  signedUp = (await signup("alice", { is_eval: true, isEval: true, role: "admin", id: "chosen" })).json;
  alice = signedUp.token;
  bob = (await signup("bob")).json.token;
});
afterAll(() => void server.close());

describe("two accounts", () => {
  it("one can't place, see, follow or cancel the other's order", async () => {
    await call("POST", "/api/cart/items", alice, { dish_id: "D0001" });
    const preview = await call("POST", "/api/orders/preview", alice);
    const confirmation_id = preview.json.confirmation_id;
    expect((await call("POST", "/api/orders", bob, { confirmation_id })).status).toBe(422);
    const placed = await call("POST", "/api/orders", alice, { confirmation_id });
    expect(placed.status).toBe(201);
    const id = placed.json.order_id;
    for (const [method, path] of [["GET", ""], ["GET", "/events"], ["POST", "/cancel"]] as const)
      expect((await call(method, `/api/orders/${id}${path}`, bob)).status, path).toBe(404);
  });
  it("a group link needs a login, hides the flat number and email, and only the host checks out", async () => {
    const group = (await call("POST", "/api/groups", alice, {})).json;
    const id = group.id ?? group.group_id;
    expect((await call("GET", `/api/groups/${id}`)).status).toBe(401);
    const seen = await call("GET", `/api/groups/${id}`, bob);
    expect(seen.status).toBe(200);
    expect(seen.text).not.toMatch(/Flat 9Z|@security\.test/);
    for (const action of ["preview", "cancel"]) expect((await call("POST", `/api/groups/${id}/${action}`, bob)).status).toBe(403);
  });
  it("sign-up ignores fields that aren't on the form", () => {
    expect(signedUp.user.isEval).toBe(false);
    expect(signedUp.user.id).not.toBe("chosen");
    expect(signedUp.user).not.toHaveProperty("role");
  });
});

describe("logins", () => {
  it("an unknown email costs the same bcrypt work as a wrong password", () => {
    expect(NO_USER_HASH).toHaveLength(60); // bcryptjs answers at once for any other length
    expect(bcrypt.getRounds(NO_USER_HASH)).toBe(10); // the cost createUser uses
  });
});

describe("browser protections", () => {
  it("are on pages, API replies and errors", async () => {
    for (const path of ["/api/meta", "/api/nope", "/api/me"]) {
      const res = await fetch(base + path);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(res.headers.get(name), `${path} ${name}`).toBe(value);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
  });
  it("are the same on Vercel, whose CDN can answer by itself", () => {
    const { headers } = JSON.parse(readFileSync("vercel.json", "utf8"));
    expect(headers).toEqual([{ source: "/(.*)", headers: Object.entries(SECURITY_HEADERS).map(([key, value]) => ({ key, value })) }]);
  });
  it("the page has no inline script, which the policy would block", () => {
    const html = readFileSync("web/index.html", "utf8");
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
  });
});
