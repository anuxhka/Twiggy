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
import { isAffirmative, isHinglish, isNegative, parsePriceCap } from "./intent.js";
import { costUsd, streamStep, type Message, type Tool } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";
import { findUngroundedDishes } from "./grounding.js";
import { currentWeather } from "../domain/weather.js";

const MAX_STEPS = 8;
const HISTORY_LIMIT = 40;

/** Events streamed to the web UI (and recorded by the eval script). */
export type GenieEvent =
  | { type: "session"; id: string }
  | { type: "text"; delta: string }
  | { type: "text_reset" }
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
  /**
   * Above ₹2,000 only: the turn in which Genie asked the user to confirm the amount again.
   * The order goes through on a yes in a LATER turn. Counting yeses instead let two of
   * them through when the first one's reply had failed and the question was never shown.
   */
  askedAgain?: number;
  /** The preview as it was shown, to show again when a yes was unclear. */
  preview?: unknown;
  /** A turn in which the user said yes to this preview but no order followed (a failed or stray reply): their next yes is a retry. */
  keptOpen?: number;
}

/** The last turn that ended with this preview as the open question. A yes only counts in the turn right after it. */
const lastOffered = (p: PendingConfirmation) => Math.max(p.turn, p.askedAgain ?? 0, p.keptOpen ?? 0);

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
/** Asked when the reply to a preview wasn't a clear yes. The preview card is shown again with it, so the order isn't spelled out twice. */
export const PLAIN_QUESTION = "Just to be sure: shall I place this order? (yes/no)";
export const PLAIN_QUESTION_HINGLISH = "Ek baar confirm kar dijiye: yeh order place kar doon? (haan/nahi)";
/** Asked by the code, not the model, so it can't be reworded, cut off or skipped. */
export const amountQuestion = (total: number, hinglish = false) =>
  hinglish
    ? `Yeh order ${rupees(total)} ka hai, yaani ₹2,000 se zyada, isliye ek baar aur confirm karna hai. ${rupees(total)} mein place kar doon? (haan/nahi)`
    : `This order comes to ${rupees(total)}, which is above ₹2,000, so I'm checking once more. Shall I place it for ${rupees(total)}? (yes/no)`;

interface SessionState {
  turn: number;
  pending?: PendingConfirmation;
  /** A price limit the user stated ("under 150"). Kept until they change it. */
  priceCap?: number;
  /** True after Genie asked whether to go over the limit. */
  capQuestionAsked?: boolean;
  /** The withheld option behind that question: a yes in the very next message raises the limit to it. */
  capOffer?: { turn: number; total: number };
}

/**
 * Price-limit gate: a preview above the user's stated limit is not shown.
 * Returns a refusal for the model, or null if the preview is within the limit.
 */
export function gatePriceCap(state: SessionState, total: number): string | null {
  if (state.priceCap == null || total <= state.priceCap) return null;
  state.capQuestionAsked = true;
  // Several options can be withheld in one turn: a yes raises the limit to the cheapest, never further.
  if (!state.capOffer || state.capOffer.turn !== state.turn || total < state.capOffer.total) state.capOffer = { turn: state.turn, total };
  state.pending = undefined; // no older preview can stand in for the withheld one
  return `PRICE_LIMIT: this cart totals ₹${total}, above the user's limit of ₹${state.priceCap}. Don't show this order. Tell the user nothing fits under ₹${state.priceCap}, name this option and its price, and ask whether they want to spend more.`;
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

// All dish and restaurant names, loaded once (the catalogue is static seed data).
let nameCache: { dishes: string[]; restaurants: string[] } | null = null;
async function catalogueNames(db: Db) {
  nameCache ??= {
    dishes: (await db.query<{ name: string }>("SELECT DISTINCT name FROM dishes")).rows.map((r) => r.name),
    restaurants: (await db.query<{ name: string }>("SELECT name FROM restaurants")).rows.map((r) => r.name),
  };
  return nameCache;
}

/** Shown when the model keeps naming dishes Twiggy doesn't sell: a question the user can answer, from what is open. */
async function askForACuisine(db: Db, city: string) {
  const { rows } = await db.query<{ cuisine: string }>("SELECT DISTINCT cuisine FROM restaurants WHERE city = $1 AND is_open ORDER BY cuisine", [city]);
  const open = rows.map((r) => r.cuisine);
  return `What are you in the mood for? ${open.length ? `Open near you right now: ${open.length > 1 ? `${open.slice(0, -1).join(", ")} and ` : ""}${open.at(-1)}. ` : ""}Name a cuisine or a dish and I'll search the menus for you.`;
}

/** Twiggy's replies carry no emojis; the model adds one now and then. */
const withoutEmoji = (text: string) => text.replace(/ ?(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200D|\uFE0F)+/gu, "");

/** Keeps the last messages, cut at a user message so tool calls and results stay paired. */
function trimHistory(messages: Message[]) {
  if (messages.length <= HISTORY_LIMIT) return messages;
  let start = messages.length - HISTORY_LIMIT;
  while (start < messages.length && messages[start]!.role !== "user") start++;
  return messages.slice(start);
}

// The two refusals after which the code shows the order again and asks (see runTurn). Left to
// the model, its own "please confirm" didn't count as the open question, so the user's next
// yes was refused as well.
const UNCLEAR_YES = "ORDER_GATE: The user's latest message is not a clear yes. Twiggy is showing them the order again and asking.";
const LATE_YES = "ORDER_GATE: The user's yes doesn't directly follow the order preview (other messages came in between), so it may be answering something else. Twiggy is showing them the order again and asking.";

/**
 * The order gate. Returns null to allow the call (possibly with rewritten args),
 * or a refusal message that is handed back to the model as the tool result.
 */
export function gatePlaceOrder(state: SessionState, userText: string, args: Record<string, unknown>): string | null {
  const p = state.pending;
  if (!p) return "ORDER_GATE: There is no current order preview (none was shown, or it expired or was withdrawn). Call preview_order and show it first.";
  if (p.turn >= state.turn)
    return "ORDER_GATE: You just created this preview. Show it to the user and wait for their yes in the next message.";
  if (!isAffirmative(userText, p.total))
    return UNCLEAR_YES;
  if (lastOffered(p) !== state.turn - 1)
    return LATE_YES;
  if (args.confirmation_id !== p.id)
    return `ORDER_GATE: Use the confirmation_id from the latest preview (${p.id}).`;
  if (state.priceCap != null && p.total > state.priceCap)
    return `PRICE_LIMIT: this order is ₹${p.total}, above the user's limit of ₹${state.priceCap}. Do not place it. Ask whether they want to spend more.`;
  // Normally unreachable: runTurn asks the amount question itself before the model runs.
  if (p.highValue && !(p.askedAgain != null && p.askedAgain < state.turn))
    return `ORDER_GATE: This order is ₹${p.total}, above ₹2,000. Tell the user the amount and ask them to confirm it once more.`;
  if (p.highValue) args.acknowledge_total = p.total; // asked again, and this yes answers that question
  return null;
}

async function saveSession(db: Db, id: string, userId: string, messages: Message[], state: SessionState) {
  await db.query(
    `INSERT INTO chat_sessions (id, user_id, messages, state, updated_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (id) DO UPDATE SET messages = EXCLUDED.messages, state = EXCLUDED.state, updated_at = now()`,
    [id, userId, JSON.stringify(messages), JSON.stringify(state)],
  );
}

type TurnOptions = {
  db: Db;
  user: UserProfile;
  sessionId?: string;
  text: string;
  emit: (e: GenieEvent) => void;
  /** Aborted when the browser disconnects: the turn stops at the next step and is saved. */
  signal?: AbortSignal;
  /**
   * The confirmation id of the last preview the browser displayed (null: none). A preview
   * the browser never showed can't be confirmed by a yes. Undefined when the caller
   * can't say (the eval scripts, an older copy of the web app).
   */
  seenPreviewId?: string | null;
};

// One turn per chat session at a time: a second message on the same session waits for
// the first to finish, so neither turn's history overwrites the other's. (Per server
// instance; the web UI already blocks sending while Genie is replying.)
const sessionQueues = new Map<string, Promise<unknown>>();

export async function runGenieTurn(opts: TurnOptions): Promise<TurnMetrics> {
  if (!opts.sessionId) return runTurn(opts);
  const key = `${opts.user.id}:${opts.sessionId}`;
  const run = (sessionQueues.get(key) ?? Promise.resolve()).catch(() => {}).then(() => runTurn(opts));
  sessionQueues.set(key, run);
  try {
    return await run;
  } finally {
    if (sessionQueues.get(key) === run) sessionQueues.delete(key);
  }
}

/** Assistant text that ends a turn cleanly, as opposed to a tool call or nothing. */
function endsWithReply(messages: Message[]) {
  const last = messages.at(-1) as { role: string; content?: unknown; tool_calls?: unknown[] } | undefined;
  return !!last && last.role === "assistant" && !last.tool_calls?.length && typeof last.content === "string" && last.content.trim() !== "";
}

/**
 * Makes a history safe to send to the model again after a turn that stopped early
 * (an error, a disconnect, the step limit): drops a tool call whose results never
 * arrived, and closes the turn with a short assistant line. Providers reject a history
 * with unanswered tool calls, which would break every later turn of the session.
 */
function closeHistory(messages: Message[], note: string) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role: string; tool_calls?: { id: string }[] };
    if (m.role === "user") break;
    if (m.role === "assistant" && m.tool_calls?.length) {
      const ids = new Set(m.tool_calls.map((c) => c.id));
      const answered = messages.slice(i + 1).filter((x) => x.role === "tool" && ids.has((x as { tool_call_id: string }).tool_call_id)).length;
      if (answered < ids.size) messages.splice(i);
      break;
    }
  }
  if (!endsWithReply(messages)) messages.push({ role: "assistant", content: note });
}

async function runTurn(opts: TurnOptions): Promise<TurnMetrics> {
  const { db, user, emit } = opts;
  const started = Date.now();
  const metrics: TurnMetrics = { toolCalls: 0, llmCalls: 0, latencyMs: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };

  const session = await loadSession(db, user, opts.sessionId);
  emit({ type: "session", id: session.id });
  const state = session.state;
  state.turn += 1;

  // Price limit: a newly stated limit replaces the old one. A "yes" to "spend more?"
  // raises it to the option the user agreed to (it does not remove it), and only in
  // the message straight after the question; a "no" or anything else lets it lapse.
  // Only the user's own words change it.
  const statedCap = parsePriceCap(opts.text);
  const offer = state.capOffer;
  state.capQuestionAsked = false;
  state.capOffer = undefined;
  let raisedCap = false;
  if (statedCap != null) {
    state.priceCap = statedCap;
  } else if (offer && offer.turn === state.turn - 1 && state.priceCap != null && isAffirmative(opts.text, offer.total)) {
    state.priceCap = Math.max(state.priceCap, offer.total);
    raisedCap = true;
  }
  // A limit stated after a preview cancels a preview above it.
  if (state.pending && state.priceCap != null && state.pending.total > state.priceCap) state.pending = undefined;

  // A "no" withdraws a pending preview, deterministically. (The yes that raised the
  // limit answered the "spend more?" question, not a preview.)
  if (state.pending && !raisedCap && isNegative(opts.text)) state.pending = undefined;
  // Nor can a yes confirm a preview the browser says it never displayed.
  if (state.pending && opts.seenPreviewId !== undefined && state.pending.id !== opts.seenPreviewId) state.pending = undefined;

  // An expired preview can't be ordered. Forgotten here, a fresh one is made in this turn and
  // one more yes is enough; kept, it would be shown again and that yes refused as well.
  const expires = Date.parse((state.pending?.preview as { expires_at?: string } | undefined)?.expires_at ?? "");
  if (expires <= Date.now()) state.pending = undefined;

  const messages: Message[] = trimHistory([...session.messages, { role: "user", content: opts.text }]);

  // The reply is in the language of this message, not of the chat so far. In a chat that has
  // switched language the model copied its own earlier replies whatever the system prompt
  // said, so there the message goes out with a note. The note is not saved.
  const hinglish = isHinglish(opts.text);
  const latest = messages.at(-1)!;
  const switched = messages.some((m) => m.role === "user" && typeof m.content === "string" && isHinglish(m.content) !== hinglish);
  const languageNote = `[Note from Twiggy: this message is in ${hinglish ? "Hinglish" : "English"}. Write the whole reply in ${hinglish ? "Hinglish" : "English"}, even though earlier messages were in another language.]`;
  const toSend = () => (switched ? messages.map((m) => (m === latest ? ({ role: "user", content: `${opts.text}\n\n${languageNote}` } as Message) : m)) : messages);

  // Is this message a yes to the preview that was the open question?
  const open = state.pending;
  const yesToPreview = !!open && !raisedCap && lastOffered(open) === state.turn - 1 && isAffirmative(opts.text, open.total);
  // Above ₹2,000 the first yes gets the amount question, from the code itself: no model
  // call, so the question always goes out as written. It counts as asked only if the
  // browser was still there to receive it.
  if (open && yesToPreview && open.highValue && open.askedAgain == null) {
    const question = amountQuestion(open.total, hinglish);
    emit({ type: "text", delta: question });
    if (!opts.signal?.aborted) open.askedAgain = state.turn;
    else open.keptOpen = state.turn; // they did say yes: their next yes gets the question again
    messages.push({ role: "assistant", content: question });
    await saveSession(db, session.id, user.id, messages, state);
    metrics.latencyMs = Date.now() - started;
    emit({ type: "done", metrics });
    return metrics;
  }

  // Genie talks to the Twiggy MCP server exactly like an external client would.
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(db, user);
  await server.connect(serverSide);
  const mcp = new Client({ name: "genie", version: "1.0.0" });
  await mcp.connect(clientSide);

  let turnFailed = false;
  try {
    const tools = toOpenAiTools((await mcp.listTools()).tools);

    const weather = await currentWeather(user.address.lat, user.address.lng); // cached; null if unavailable
    // One model reply, retried while it comes back cut off (provider ended it without
    // a normal finish). The UI drops the partial text on each retry. After 3 cut-offs
    // a short fixed reply is shown instead of a broken sentence.
    const replaceReply = (r: Awaited<ReturnType<typeof streamStep>>, text: string) => {
      emit({ type: "text_reset" });
      emit({ type: "text", delta: text });
      return { ...r, text, toolCalls: [], finishReason: "stop" };
    };
    const complete = async (msgs: Message[], mustCall?: string) => {
      const onText = (delta: string) => emit({ type: "text", delta: withoutEmoji(delta) });
      let r = await streamStep(msgs, tools, onText, mustCall);
      for (let attempt = 1; ; attempt++) {
        metrics.llmCalls++;
        metrics.inputTokens += r.usage.input;
        metrics.outputTokens += r.usage.output;
        // A finished reply must have text: an empty one would be stored as a null message,
        // which providers reject, breaking the session. Treat it like a cut-off.
        if (r.toolCalls.length > 0 || (r.finishReason === "stop" && r.text.trim() !== "")) return r;
        if (attempt >= 3) return replaceReply(r, "Sorry, my reply didn't come through. Could you send that again?");
        emit({ type: "text_reset" });
        r = await streamStep(msgs, tools, onText, mustCall);
      }
    };

    let groundingChecked = false;
    // The cart as it was when the user wrote. Refreshing it after every step made the model
    // describe a dish it had just added as one the user already had ("keeping your cart").
    const system: Message = { role: "system", content: buildSystemPrompt(user, await viewCart(db, user), weather, hinglish) };
    let previewOwed = false; // the cart changed in this turn and no preview has followed yet
    for (let step = 0; step < MAX_STEPS; step++) {
      if (opts.signal?.aborted) break; // the user left: stop spending LLM calls
      let result = await complete([system, ...toSend()]);

      // A changed cart is always followed by a preview: now and then the model answers
      // without one, so that answer is dropped and the preview call is made compulsory.
      if (result.toolCalls.length === 0 && previewOwed) {
        previewOwed = false;
        emit({ type: "text_reset" });
        result = await complete([system, ...toSend()], "preview_order");
      }

      // Grounding check (in code): a final reply that names dishes Twiggy doesn't
      // sell is cleared and rewritten once, with the invented names pointed out.
      // The rewrite is checked too; if it still invents dishes, a fixed reply is shown.
      if (result.toolCalls.length === 0 && !groundingChecked) {
        groundingChecked = true;
        const names = await catalogueNames(db);
        const invented = findUngroundedDishes(result.text, names.dishes, names.restaurants);
        if (invented.length) {
          emit({ type: "text_reset" });
          const note: Message = {
            role: "user",
            content: `[Automatic check by Twiggy, not from the user] Your reply named ${invented.map((d) => `"${d}"`).join(", ")}, which Twiggy does not sell. Rewrite the same reply without those: suggest Twiggy cuisines, or dishes that tools returned.`,
          };
          result = await complete([system, ...toSend(), { role: "assistant", content: result.text }, note]);
          if (result.toolCalls.length === 0 && findUngroundedDishes(result.text, names.dishes, names.restaurants).length)
            result = replaceReply(result, await askForACuisine(db, user.city));
        }
      }

      messages.push({
        role: "assistant",
        content: result.text || null,
        ...(result.toolCalls.length
          ? {
              tool_calls: result.toolCalls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: c.arguments || "{}" },
                // Echo provider data back unchanged (Gemini's thought signature).
                ...(c.extra_content ? { extra_content: c.extra_content } : {}),
              })),
            }
          : {}),
      });
      if (result.toolCalls.length === 0) break;

      let askAgain = false; // the reply to the preview was unclear or late: show the order and ask, below
      for (const call of result.toolCalls) {
        metrics.toolCalls++;
        let args: Record<string, unknown> = {};
        try {
          const parsed: unknown = call.arguments ? JSON.parse(call.arguments) : {};
          // Some models send null for "no arguments", or for each one they don't use.
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== null));
        } catch {
          args = {};
        }
        emit({ type: "tool_call", id: call.id, name: call.name, args });

        const refusal = call.name === "place_order" ? gatePlaceOrder(state, opts.text, args) : null;
        if (refusal === UNCLEAR_YES || refusal === LATE_YES) askAgain = true;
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

        // Price-limit gate: a preview over the user's stated limit is withheld.
        if (ok && call.name === "preview_order") {
          const capRefusal = gatePriceCap(state, data.total);
          if (capRefusal) {
            ok = false;
            text = capRefusal;
            data = undefined;
          }
        }

        // Keep the gate's view of the world in sync with what actually happened.
        // Only a preview the browser was still there to receive counts as shown.
        if (ok && call.name === "preview_order") {
          if (!opts.signal?.aborted) state.pending = { id: data.confirmation_id, total: data.total, highValue: data.high_value, turn: state.turn, preview: data };
          // A preview within the limit, after a dearer one was held back: the open question
          // is now this preview. A yes must not also raise the limit to the dearer option.
          state.capOffer = undefined;
          state.capQuestionAsked = false;
        }
        if (ok && (CART_TOOLS.has(call.name) || call.name === "place_order")) state.pending = undefined;
        if (ok && CART_TOOLS.has(call.name)) previewOwed = data.item_count > 0; // emptied: nothing to preview
        else if (call.name === "preview_order" || call.name === "place_order") previewOwed = false;

        emit({ type: "tool_result", id: call.id, name: call.name, ok, summary: summarize(call.name, ok, text, data), data, ...(refusal ? { blockedBy: "order_gate" as const } : {}) });
        if (ok && (CART_TOOLS.has(call.name) || call.name === "view_cart")) emit({ type: "cart", cart: data });
        // The cart panel goes with the preview, and with a refused order: the cart may have been
        // changed from another tab, and the two must not show different totals.
        if (!refusal && ((ok && call.name === "preview_order") || (!ok && call.name === "place_order"))) emit({ type: "cart", cart: await viewCart(db, user) });
        if (ok && call.name === "preview_order") emit({ type: "preview", preview: data });
        if (ok && ["place_order", "track_order", "cancel_order"].includes(call.name)) {
          emit({ type: "order", order: data });
          if (call.name === "place_order") emit({ type: "cart", cart: await viewCart(db, user) });
        }

        messages.push({ role: "tool", tool_call_id: call.id, content: text });
      }

      // One more yes, not two: the code shows the same preview and asks in plain words, and
      // that is now the open question the next yes answers.
      if (askAgain && state.pending?.preview) {
        emit({ type: "text_reset" });
        emit({ type: "preview", preview: state.pending.preview });
        const question = hinglish ? PLAIN_QUESTION_HINGLISH : PLAIN_QUESTION;
        emit({ type: "text", delta: question });
        messages.push({ role: "assistant", content: question });
        if (!opts.signal?.aborted) state.pending.keptOpen = state.turn;
        break;
      }
    }
    // Out of steps without a final answer: say so instead of ending in silence.
    if (!opts.signal?.aborted && !endsWithReply(messages)) {
      const note = "I couldn't finish that in one go. Tell me what you'd like me to do next.";
      emit({ type: "text", delta: note });
      closeHistory(messages, note);
    }
  } catch (err) {
    turnFailed = true;
    throw err;
  } finally {
    await mcp.close();
    await server.close();
    // What the user may never have seen can't be confirmed by their next "yes": a preview
    // made in a turn the browser left.
    if (state.pending && opts.signal?.aborted && state.pending.turn === state.turn) state.pending = undefined;
    // They did say yes to the open preview. If no order followed (the reply failed, or said
    // something else), their next yes is the same answer again, not a yes to something new.
    if (yesToPreview && state.pending && state.pending.id === open!.id) state.pending.keptOpen = state.turn;
    // Saved even when the turn failed: a preview the user already saw (state.pending)
    // and the session itself must survive, or their next "yes" finds nothing.
    closeHistory(messages, turnFailed ? "(Genie hit a problem and this reply was cut short.)" : "(This reply was interrupted.)");
    try {
      await saveSession(db, session.id, user.id, messages, state);
    } catch (err) {
      if (!turnFailed) throw err;
      console.error("Could not save the chat session after a failed turn", err);
    }
  }

  metrics.latencyMs = Date.now() - started;
  metrics.costUsd = costUsd({ input: metrics.inputTokens, output: metrics.outputTokens });
  emit({ type: "done", metrics });
  return metrics;
}
