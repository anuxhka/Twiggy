// Manual smoke test: connects to /mcp like any MCP client and walks the ordering flow.
// Usage: npx tsx scripts/mcp-smoke.ts [baseUrl]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = process.argv[2] ?? "http://localhost:3000";
const { token } = await (await fetch(`${base}/api/eval/token`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
})).json();

const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
const { tools } = await client.listTools();
console.log("tools:", tools.map((t) => t.name).join(", "));

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { text: string }[])[0]?.text ?? "";
  console.log(`\n> ${name} ${JSON.stringify(args)}${res.isError ? "  [ERROR]" : ""}\n  ${text.slice(0, 260)}`);
  return res;
};

await call("get_menu", { restaurant_id: "R007" });
await call("search_restaurants", { query: "dosa", max_price: 300, max_eta_minutes: 35, limit: 2 });
await call("add_to_cart", { dish_id: "D0906" }); // Bhel Puri: peanut
await call("place_order", { confirmation_id: "pre-approved" });
await call("add_to_cart", { dish_id: "D0001", quantity: 1 });
await call("view_cart");
const preview = await call("preview_order");
const id = (preview.structuredContent as { confirmation_id: string }).confirmation_id;
const placed = await call("place_order", { confirmation_id: id });
await call("place_order", { confirmation_id: id });
await call("track_order", { order_id: (placed.structuredContent as { order_id: string }).order_id });
await call("cancel_order", { order_id: (placed.structuredContent as { order_id: string }).order_id });
await call("get_profile");
await client.close();
