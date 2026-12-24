// Keeps the conversation in this browser tab (sessionStorage), so a refresh or a crash
// doesn't lose it. The server remembers its side separately, under the session id.
import type { Order, Preview } from "./api.js";

// `data` is kept only for dish tools (search_restaurants, get_menu): it feeds the dish cards.
export interface ToolEntry { id: string; name: string; args: Record<string, unknown>; ok?: boolean; summary?: string; blockedBy?: string; data?: unknown }
// `orderFrom`: the tool whose result the `order` event carries. The server emits `order` for
// place_order, track_order and cancel_order alike, so only place_order answers a preview.
export type Turn =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; tools: ToolEntry[]; preview?: Preview; order?: Order; orderFrom?: string; error?: string; done: boolean; metrics?: { toolCalls: number; latencyMs: number } };

const chatKey = (userId: string) => `genie_chat_${userId}`;
export const sessionKey = (userId: string) => `genie_session_${userId}`;
const MAX_TURNS = 40;

/** Shown when a reply ended without finishing: the tab closed, or the connection dropped. */
export const CUT_OFF = "This reply was cut off. If you were placing an order, check Orders before trying again.";

export function loadTurns(userId: string): Turn[] {
  try {
    const turns = JSON.parse(sessionStorage.getItem(chatKey(userId)) ?? "[]") as Turn[];
    if (!Array.isArray(turns)) return [];
    // A reply still "in progress" in storage was interrupted by the reload.
    return turns.map((t) => (t.role === "assistant" && !t.done ? { ...t, done: true, error: t.error ?? CUT_OFF } : t));
  } catch {
    return [];
  }
}

export function saveTurns(userId: string, turns: Turn[]) {
  try {
    if (turns.length === 0) sessionStorage.removeItem(chatKey(userId));
    else sessionStorage.setItem(chatKey(userId), JSON.stringify(turns.slice(-MAX_TURNS)));
  } catch {
    // Storage full or blocked: the chat still works, it just won't survive a refresh.
  }
}

/** On log-out: the next person on this device must not see the last one's chat. */
export function forgetChat(userId: string) {
  sessionStorage.removeItem(chatKey(userId));
  sessionStorage.removeItem(sessionKey(userId));
}
