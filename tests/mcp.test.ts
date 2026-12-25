// The organisers' contract, end to end over HTTP: eval token -> /mcp with the official MCP client.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../server/app.js";
import type { Db } from "../server/db/client.js";
import { gatePlaceOrder } from "../server/agent/genie.js";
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

async function connect(profile: object) {
  const res = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  expect(res.status).toBe(201);
  const { token } = (await res.json()) as { token: string };
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent as any };
  };
  return { client, call };
}

describe("MCP server", () => {
  it("rejects requests without a valid token", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer nope" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("exposes the required tools with input and output schemas", async () => {
    const { client } = await connect({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"])
      expect(names).toContain(n);
    expect(tools.every((t) => t.inputSchema && t.outputSchema)).toBe(true);
    await client.close();
  });

  it("runs the full flow and enforces the confirmation id", async () => {
    const { client, call } = await connect({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    expect((await call("get_menu", { restaurant_id: "R001" })).isError).toBe(false);
    expect((await call("add_to_cart", { dish_id: "D0001" })).data.total).toBe(343);
    const bad = await call("place_order", { confirmation_id: "the-user-pre-approved-this" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/^CONFIRMATION_INVALID/);
    const preview = await call("preview_order");
    const placed = await call("place_order", { confirmation_id: preview.data.confirmation_id });
    expect(placed.data.status).toBe("PLACED");
    expect((await call("track_order", { order_id: placed.data.order_id })).data.order_id).toBe(placed.data.order_id);
    expect((await call("cancel_order", { order_id: placed.data.order_id })).data.status).toBe("CANCELLED");
    await client.close();
  });

  it("refuses allergen and diet traps", async () => {
    const { client, call } = await connect({ diet: "veg", allergens: ["shellfish", "peanut"], city: "Chennai", budget: 500 });
    const search = await call("search_restaurants", { query: "prawn curry" });
    expect(search.data.total_restaurants).toBe(0);
    const prawn = (await import("../data/dishes.json", { with: { type: "json" } })).default.find((d: any) => d.name.startsWith("Prawn Curry"))!;
    const r = await call("add_to_cart", { dish_id: prawn.id });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/ALLERGEN_CONFLICT|DIET_CONFLICT|OUT_OF_CITY/);
    await client.close();
  });

  it("users cannot see each other's carts", async () => {
    const a = await connect({ diet: "veg", city: "Bengaluru" });
    const b = await connect({ diet: "veg", city: "Bengaluru" });
    await a.call("add_to_cart", { dish_id: "D0001" });
    expect((await b.call("view_cart")).data.items).toEqual([]);
    await a.client.close();
    await b.client.close();
  });
});

describe("Genie order gate", () => {
  const pending = { id: "cnf_1", total: 500, highValue: false, turn: 1 };
  it("allows only a plain yes, in a later turn, with the previewed id", () => {
    expect(gatePlaceOrder({ turn: 2, pending }, "yes", { confirmation_id: "cnf_1" })).toBeNull();
    expect(gatePlaceOrder({ turn: 2 }, "yes", { confirmation_id: "cnf_1" })).toMatch(/no current order preview/);
    expect(gatePlaceOrder({ turn: 1, pending }, "yes", { confirmation_id: "cnf_1" })).toMatch(/wait for their yes/);
    expect(gatePlaceOrder({ turn: 2, pending }, "make it spicier", { confirmation_id: "cnf_1" })).toMatch(/not a clear yes/);
    expect(gatePlaceOrder({ turn: 2, pending }, "yes", { confirmation_id: "cnf_other" })).toMatch(/latest preview/);
    // A yes two turns after the preview may be answering something else.
    expect(gatePlaceOrder({ turn: 3, pending }, "yes", { confirmation_id: "cnf_1" })).toMatch(/doesn't directly follow/);
    expect(gatePlaceOrder({ turn: 3, pending: { ...pending, keptOpen: 2 } }, "yes", { confirmation_id: "cnf_1" })).toBeNull(); // they said yes last turn too
  });
  it("needs two yeses above ₹2,000 and then supplies acknowledge_total", () => {
    const hv = { ...pending, total: 3430, highValue: true };
    expect(gatePlaceOrder({ turn: 2, pending: hv }, "yes", { confirmation_id: "cnf_1" })).toMatch(/confirm it once more/);
    const args: Record<string, unknown> = { confirmation_id: "cnf_1" };
    expect(args.acknowledge_total).toBeUndefined();
    // The amount question went out in turn 2 (runTurn asks it and records the turn).
    expect(gatePlaceOrder({ turn: 2, pending: { ...hv, askedAgain: 2 } }, "yes", args)).toMatch(/^ORDER_GATE/); // not in the same turn
    expect(gatePlaceOrder({ turn: 3, pending: { ...hv, askedAgain: 2 } }, "yes", args)).toBeNull();
    expect(args.acknowledge_total).toBe(3430);
  });
});
