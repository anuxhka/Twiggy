// Simple MCP clients: a bare fetch that accepts only JSON must still work, because
// this server always answers with plain JSON (the SDK alone would reply 406).
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import type { Db } from "../server/db/client.js";
import { testDb } from "./helpers.js";

let db: Db;
let server: Server;
let base: string;
let token: string;

beforeAll(async () => {
  db = await testDb();
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }),
  });
  expect(res.status).toBe(201);
  ({ token } = (await res.json()) as { token: string });
});
afterAll(async () => {
  server.close();
  await db.close();
});

async function toolsList(accept: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${token}` };
  if (accept !== null) headers.accept = accept;
  return fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
}

describe("POST /mcp Accept header", () => {
  for (const accept of ["application/json", "*/*", "application/json, text/event-stream"]) {
    it(`answers tools/list with JSON for Accept: ${accept}`, async () => {
      const res = await toolsList(accept);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/application\/json/);
      const body = (await res.json()) as { jsonrpc: string; id: number; result?: { tools: { name: string }[] } };
      expect(body.jsonrpc).toBe("2.0");
      expect(body.id).toBe(1);
      expect(body.result?.tools.map((t) => t.name)).toContain("search_restaurants");
    });
  }

  it("still requires a valid token", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: "Bearer nope" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });
});

// Found by the specialist review (24 Dec): things a real MCP client runs into.
describe("what real MCP clients send", () => {
  const rpc = async (body: unknown, auth = `Bearer ${token}`) =>
    fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", authorization: auth }, body: JSON.stringify(body) });

  it("a null argument means 'not set', not an error", async () => {
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_restaurants", arguments: { query: "dosa", cuisine: null, veg_only: null, max_price: null } } });
    const body = (await res.json()) as { result: { isError?: boolean; structuredContent: { results: unknown[] } } };
    expect(body.result.isError).toBeFalsy();
    expect(body.result.structuredContent.results.length).toBeGreaterThan(0);
  });
  it("no arguments sent as null is the same as none", async () => {
    for (const name of ["view_cart", "get_profile"]) {
      const res = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: null } });
      const body = (await res.json()) as { error?: unknown; result?: { isError?: boolean } };
      expect([name, body.error, body.result?.isError]).toEqual([name, undefined, undefined]);
    }
  });
  it("a bad token is reported as a bad token", async () => {
    const res = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "Bearer tg_expired_or_mistyped");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="twiggy", error="invalid_token"');
    const none = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(none.headers.get("www-authenticate")).toBe('Bearer realm="twiggy"');
  });
  it("OAuth discovery paths answer 404 in JSON, not the web page", async () => {
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
      const res = await fetch(base + path);
      expect([res.status, res.headers.get("content-type")?.includes("application/json")], path).toEqual([404, true]);
    }
  });
});
