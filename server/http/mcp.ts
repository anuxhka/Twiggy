// POST /mcp: the remote MCP endpoint (Streamable HTTP transport).
//
// Stateless mode: each request authenticates with its bearer token, gets a
// fresh McpServer bound to that user, and is answered with plain JSON. No
// in-memory sessions means it works the same on one server, many servers or
// serverless, and a restart never breaks a connected client.
import { Router, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Db } from "../db/client.js";
import { createMcpServer } from "../mcp/server.js";
import { requireUser } from "./auth.js";

export function mcpRouter(db: Db): Router {
  const r = Router();

  // Browser-based MCP clients (e.g. Inspector in direct mode) need CORS.
  // Safe with "*" because auth is a bearer header, not a cookie.
  r.use("/mcp", (req, res, next) => {
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
      "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
      "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
    });
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  r.post("/mcp", requireUser(db), async (req: Request, res: Response) => {
    acceptJsonAndEventStream(req);
    dropNullArguments(req.body);
    const server = createMcpServer(db, req.user!);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  // Stateless server: no server-initiated stream and no sessions to delete.
  const notAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. Use POST." }, id: null });
  };
  r.get("/mcp", notAllowed);
  r.delete("/mcp", notAllowed);

  return r;
}

/**
 * Some function-calling stacks send every parameter and use null for "not set"
 * ({"query":"dosa","cuisine":null}). The tool schemas say optional, not nullable, so those
 * calls were refused. A null argument is treated as left out.
 */
export function dropNullArguments(body: unknown) {
  for (const message of Array.isArray(body) ? body : [body]) {
    const m = message as { method?: unknown; params?: { arguments?: unknown } | null } | null;
    if (!m || typeof m !== "object" || m.method !== "tools/call" || !m.params || typeof m.params !== "object") continue;
    // No arguments at all, sent as null: view_cart and preview_order take none.
    if (m.params.arguments === null) m.params.arguments = {};
    const args = m.params.arguments;
    if (!args || typeof args !== "object" || Array.isArray(args)) continue;
    for (const [key, value] of Object.entries(args)) if (value === null) delete (args as Record<string, unknown>)[key];
  }
}

/**
 * The SDK transport answers 406 unless a POST's Accept header lists both
 * application/json and text/event-stream, as the MCP spec asks clients to send. This
 * server always replies with plain JSON (enableJsonResponse), never a stream, so a
 * simple client that sends only "Accept: application/json", a wildcard, or no Accept
 * at all can be served fine: add whichever of the two types is missing before the
 * transport checks. The transport reads headers from req.headers and, for some
 * lookups, req.rawHeaders, so both are updated.
 */
function acceptJsonAndEventStream(req: Request) {
  const current = req.headers.accept ?? "";
  const missing = ["application/json", "text/event-stream"].filter((t) => !current.includes(t));
  if (missing.length === 0) return;
  const value = [current, ...missing].filter(Boolean).join(", ");
  req.headers.accept = value;
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    if (raw[i]!.toLowerCase() === "accept") raw.splice(i, 2);
  }
  raw.push("Accept", value);
}
