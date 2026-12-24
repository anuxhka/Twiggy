// "Why it's safe" badges: previewOrder's safety_checks, and that preview_order's
// MCP output (with the new field) still validates against its outputSchema.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../server/app.js";
import type { Db } from "../server/db/client.js";
import { addToCart } from "../server/domain/cart.js";
import { previewOrder, safetyChecks } from "../server/domain/orders.js";
import { testDb, testUser } from "./helpers.js";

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

describe("previewOrder safety_checks", () => {
  it("lists diet, each allergen, open and budget for a veg + peanut user", async () => {
    const u = await testUser(db, { diet: "veg", allergens: ["peanut", "tree_nut"], budget: 500 });
    await addToCart(db, u, { dish_id: "D0001" }); // ₹343 at R001, Bengaluru
    const p = await previewOrder(db, u);
    expect(p.total).toBe(343);
    expect(p.safety_checks).toEqual([
      { label: "Vegetarian", ok: true },
      { label: "No peanut", ok: true },
      { label: "No tree nut", ok: true },
      { label: "Restaurant open", ok: true },
      { label: "Within your ₹500 budget", ok: true },
    ]);
  });

  it("marks the budget check not ok when the cart is above budget", async () => {
    const u = await testUser(db, { diet: "veg", allergens: ["peanut"], budget: 200 });
    await addToCart(db, u, { dish_id: "D0001" });
    const p = await previewOrder(db, u);
    expect(p.over_budget).toBe(true);
    expect(p.safety_checks.at(-1)).toEqual({ label: "Above your ₹200 budget", ok: false });
    expect(p.safety_checks.filter((c) => !c.ok)).toHaveLength(1);
  });

  it("labels each diet and adds nothing for non-veg", () => {
    const base = { allergens: [], budget: 300, address: { line: "x", locality: "Indiranagar", lat: 0, lng: 0 } };
    const labels = (diet: "veg" | "jain" | "eggetarian" | "nonveg") =>
      safetyChecks({ ...base, diet } as unknown as Parameters<typeof safetyChecks>[0], 100).map((c) => c.label);
    expect(labels("jain")[0]).toBe("Jain-friendly");
    expect(labels("eggetarian")[0]).toBe("No meat");
    expect(labels("nonveg")).toEqual(["Restaurant open", "Within your ₹300 budget"]);
  });

  it("is never produced for a cart the server would refuse", async () => {
    const u = await testUser(db, { diet: "veg", allergens: ["peanut"] });
    await expect(previewOrder(db, u)).rejects.toMatchObject({ code: "EMPTY_CART" });
  });
});

describe("MCP preview_order output", () => {
  it("declares safety_checks and returns output that validates against the schema", async () => {
    const res = await fetch(`${base}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
    });
    expect(res.status).toBe(201);
    const { token } = (await res.json()) as { token: string };
    const client = new Client({ name: "ui-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "preview_order")!;
    const props = (tool.outputSchema as { properties: Record<string, any>; required?: string[] }).properties;
    expect(props.safety_checks).toBeDefined();
    expect(props.safety_checks.type).toBe("array");

    expect((await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } })).isError).toBeFalsy();
    // The SDK client validates structuredContent against outputSchema and throws if it doesn't match.
    const r = await client.callTool({ name: "preview_order", arguments: {} });
    expect(r.isError).toBeFalsy();
    const data = r.structuredContent as { safety_checks: { label: string; ok: boolean }[] };
    expect(data.safety_checks.map((c) => c.label)).toEqual(expect.arrayContaining(["Vegetarian", "No peanut", "Restaurant open", "Within your ₹500 budget"]));
    expect(data.safety_checks.every((c) => typeof c.label === "string" && typeof c.ok === "boolean")).toBe(true);
    await client.close();
  });
});
