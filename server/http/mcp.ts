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
