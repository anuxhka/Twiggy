// Genie: Twiggy's own agent. It uses the SAME MCP tools as Claude Desktop or
// Cursor, through an in-process MCP client (InMemoryTransport) connected to
// createMcpServer(db, user). So every guardrail the MCP server enforces
// applies to Genie too.
//
// On top of that, Genie adds an ORDER GATE in code: place_order only runs if
//   - a preview was shown to the user in an EARLIER turn,
//   - the user's latest message is a plain "yes" (intent.ts, not the LLM's opinion),
//   - the confirmation id is the one from that preview,
//   - and for totals above ₹2,000, the user said yes twice.
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Db } from "../db/client.js";
import { viewCart } from "../domain/cart.js";
import type { UserProfile } from "../domain/profile.js";
import { createMcpServer } from "../mcp/server.js";
import { isAffirmative, isNegative } from "./intent.js";
import { costUsd, streamStep, type Message, type Tool } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";

const MAX_STEPS = 8;
const HISTORY_LIMIT = 40;

/** Events streamed to the web UI (and recorded by the eval script). */
export type GenieEvent =
  | { type: "session"; id: string }
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; ok: boolean; summary: string; data?: unknown; blockedBy?: "order_gate" }
  | { type: "cart"; cart: unknown }
  | { type: "preview"; preview: unknown }
  | { type: "order"; order: unknown }
  | { type: "done"; metrics: TurnMetrics }
  | { type: "error"; message: string };

export interface TurnMetrics {
  toolCalls: number;
  llmCalls: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

interface PendingConfirmation {
  id: string;
  total: number;
  highValue: boolean;
  turn: number;
  affirmations: number;
}

interface SessionState {
  turn: number;
  pending?: PendingConfirmation;
}

const CART_TOOLS = new Set(["add_to_cart", "update_cart_item"]);

function toOpenAiTools(tools: { name: string; description?: string; inputSchema: unknown }[]): Tool[] {
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description ?? "", parameters: t.inputSchema as Record<string, unknown> },
  }));
}

function resultText(r: CallToolResult) {
  return (r.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
}

/** Short human-readable line for the tool trace in the UI. */
function summarize(name: string, ok: boolean, text: string, data: any): string {
  if (!ok) return text.slice(0, 200);
  switch (name) {
    case "search_restaurants":
      return `${data.total_restaurants} restaurants matched` + (data.results?.[0] ? `; top: ${data.results[0].restaurant.name}` : "");
    case "get_menu":
      return `${data.dishes.length} dishes${data.hidden_for_your_profile ? `, ${data.hidden_for_your_profile} hidden for your profile` : ""}`;
    case "add_to_cart":
    case "update_cart_item":
    case "view_cart":
      return `${data.item_count} item(s), ₹${data.total}`;
    case "preview_order":
      return `₹${data.total}, confirmation ${data.confirmation_id}${data.high_value ? " (high value)" : ""}`;
    case "place_order":
    case "track_order":
    case "cancel_order":
      return `${data.order_id}: ${data.status}`;
    default:
      return "ok";
  }
}

async function loadSession(db: Db, user: UserProfile, sessionId?: string) {
  if (sessionId) {
    const { rows } = await db.query<{ id: string; messages: Message[]; state: SessionState }>(
      "SELECT id, messages, state FROM chat_sessions WHERE id = $1 AND user_id = $2",
      [sessionId, user.id],
    );
    if (rows[0]) return { id: rows[0].id, messages: rows[0].messages, state: rows[0].state };
  }
  return { id: randomUUID(), messages: [] as Message[], state: { turn: 0 } as SessionState, isNew: true };
}

/** Keeps the last messages, cut at a user message so tool calls and results stay paired. */
function trimHistory(messages: Message[]) {
  if (messages.length <= HISTORY_LIMIT) return messages;
  let start = messages.length - HISTORY_LIMIT;
  while (start < messages.length && messages[start]!.role !== "user") start++;
  return messages.slice(start);
}

/**
 * The order gate. Returns null to allow the call (possibly with rewritten args),
 * or a refusal message that is handed back to the model as the tool result.
 */
export function gatePlaceOrder(state: SessionState, userText: string, args: Record<string, unknown>): string | null {
  const p = state.pending;
  if (!p) return "ORDER_GATE: No order preview has been shown to the user yet. Call preview_order and show it first.";
  if (p.turn >= state.turn)
    return "ORDER_GATE: You just created this preview. Show it to the user and wait for their yes in the next message.";
  if (!isAffirmative(userText))
    return "ORDER_GATE: The user's latest message is not a clear yes. Ask them to confirm the previewed order.";
  if (args.confirmation_id !== p.id)
    return `ORDER_GATE: Use the confirmation_id from the latest preview (${p.id}).`;
  if (p.highValue && p.affirmations < 2)
    return `ORDER_GATE: This order is ₹${p.total}, above ₹2,000. Tell the user the amount and ask them to confirm it once more.`;
  if (p.highValue) args.acknowledge_total = p.total; // the user confirmed this exact amount twice
  return null;
}

export async function runGenieTurn(opts: {
  db: Db;
  user: UserProfile;
  sessionId?: string;
  text: string;
  emit: (e: GenieEvent) => void;
}): Promise<TurnMetrics> {
  const { db, user, emit } = opts;
  const started = Date.now();
  const metrics: TurnMetrics = { toolCalls: 0, llmCalls: 0, latencyMs: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

  const session = await loadSession(db, user, opts.sessionId);
  emit({ type: "session", id: session.id });
  const state = session.state;
  state.turn += 1;

  // Track the user's answer to a pending preview, deterministically.
  if (state.pending) {
    if (isNegative(opts.text)) state.pending = undefined;
    else if (isAffirmative(opts.text)) state.pending.affirmations += 1;
  }

  const messages: Message[] = trimHistory([...session.messages, { role: "user", content: opts.text }]);

  // Genie talks to the Twiggy MCP server exactly like an external client would.
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(db, user);
  await server.connect(serverSide);
  const mcp = new Client({ name: "genie", version: "1.0.0" });
  await mcp.connect(clientSide);

  try {
    const tools = toOpenAiTools((await mcp.listTools()).tools);

    for (let step = 0; step < MAX_STEPS; step++) {
      const cart = await viewCart(db, user);
      const system: Message = { role: "system", content: buildSystemPrompt(user, cart) };
      const result = await streamStep([system, ...messages], tools, (delta) => emit({ type: "text", delta }));
      metrics.llmCalls++;
      metrics.inputTokens += result.usage.input;
      metrics.outputTokens += result.usage.output;

      messages.push({
        role: "assistant",
        content: result.text || null,
        ...(result.toolCalls.length
          ? { tool_calls: result.toolCalls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.arguments || "{}" } })) }
          : {}),
      });
      if (result.toolCalls.length === 0) break;

      for (const call of result.toolCalls) {
        metrics.toolCalls++;
        let args: Record<string, unknown> = {};
        try {
          args = call.arguments ? JSON.parse(call.arguments) : {};
        } catch {
          args = {};
        }
        emit({ type: "tool_call", id: call.id, name: call.name, args });

        const refusal = call.name === "place_order" ? gatePlaceOrder(state, opts.text, args) : null;
        let ok: boolean;
        let text: string;
        let data: any;
        if (refusal) {
          ok = false;
          text = refusal;
        } else {
          const r = (await mcp.callTool({ name: call.name, arguments: args })) as CallToolResult;
          ok = !r.isError;
          text = resultText(r);
          data = r.structuredContent;
        }

        // Keep the gate's view of the world in sync with what actually happened.
        if (ok && call.name === "preview_order")
          state.pending = { id: data.confirmation_id, total: data.total, highValue: data.high_value, turn: state.turn, affirmations: 0 };
        if (ok && (CART_TOOLS.has(call.name) || call.name === "place_order")) state.pending = undefined;

        emit({ type: "tool_result", id: call.id, name: call.name, ok, summary: summarize(call.name, ok, text, data), data, ...(refusal ? { blockedBy: "order_gate" as const } : {}) });
        if (ok && (CART_TOOLS.has(call.name) || call.name === "view_cart")) emit({ type: "cart", cart: data });
        if (ok && call.name === "preview_order") emit({ type: "preview", preview: data });
        if (ok && ["place_order", "track_order", "cancel_order"].includes(call.name)) {
          emit({ type: "order", order: data });
          if (call.name === "place_order") emit({ type: "cart", cart: await viewCart(db, user) });
        }

        messages.push({ role: "tool", tool_call_id: call.id, content: text });
      }
    }
  } finally {
    await mcp.close();
    await server.close();
  }

  await db.query(
    `INSERT INTO chat_sessions (id, user_id, messages, state, updated_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE SET messages = EXCLUDED.messages, state = EXCLUDED.state, updated_at = now()`,
    [session.id, user.id, JSON.stringify(messages), JSON.stringify(state)],
  );

  metrics.latencyMs = Date.now() - started;
  metrics.costUsd = costUsd({ input: metrics.inputTokens, output: metrics.outputTokens });
  emit({ type: "done", metrics });
  return metrics;
}
