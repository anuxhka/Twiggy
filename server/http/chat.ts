// POST /api/chat: one Genie turn, streamed to the browser as Server-Sent Events.
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { runGenieTurn, type GenieEvent } from "../agent/genie.js";
import { APIConnectionTimeoutError } from "openai";
import { llmConfigured, LlmQuotaError, LlmTimeoutError } from "../agent/llm.js";
import { requireUser } from "./auth.js";

// Half of a UTF-16 surrogate pair (a broken emoji): Postgres can't store it in JSON.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function chatRouter(db: Db): Router {
  const r = Router();

  // Each turn spends LLM calls on the server's key, and the free-tier pacing queue is
  // shared by everyone: cap turns per user so one person can't drain it for all.
  const chatLimiter = rateLimit({
    windowMs: 60_000,
    limit: 15,
    keyGenerator: (req) => `user:${req.user!.id}`,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many messages to Genie. Wait a minute and try again." },
  });

  r.post("/chat", requireUser(db), chatLimiter, async (req, res) => {
    const body = z.object({
      message: z.string().trim().min(1).max(2000)
        // NUL bytes and half an emoji can't be stored; refuse them before any LLM call.
        .refine((m) => !m.includes("\u0000") && !LONE_SURROGATE.test(m), "Message has characters that can't be read"),
      session_id: z.string().uuid().optional(),
      // The last order preview this browser displayed (null: none). Older copies of the app don't send it.
      seen_preview: z.string().max(80).nullable().optional(),
    }).parse(req.body);
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    res.flushHeaders();
    const emit = (e: GenieEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);

    if (!llmConfigured()) {
      emit({ type: "error", message: "Genie is not configured on this server (missing LLM_API_KEY)." });
      res.end();
      return;
    }
    // If the browser goes away mid-turn, stop at the next step (the turn is still saved).
    const left = new AbortController();
    res.on("close", () => left.abort());
    try {
      await runGenieTurn({ db, user: req.user!, sessionId: body.session_id, text: body.message, emit, signal: left.signal, seenPreviewId: body.seen_preview });
    } catch (err) {
      if (err instanceof LlmQuotaError) {
        const ms = err.retryAfterMs ?? 0;
        const wait = ms <= 0 ? "" : ms < 3_600_000 ? ` (try again in about ${Math.max(1, Math.ceil(ms / 60_000))} min)` : ` (resets in about ${Math.ceil(ms / 3_600_000)} h)`;
        emit({
          type: "error",
          message: `Genie has used up its free AI quota for now${wait}. You can still order from the Group order tab or any MCP client.`,
        });
      } else if (err instanceof LlmTimeoutError || err instanceof APIConnectionTimeoutError) {
        console.error("Genie turn timed out", (err as Error).message);
        emit({ type: "error", message: "Genie is taking too long to answer. Your cart is safe; please try again." });
      } else {
        console.error("Genie turn failed", err);
        emit({ type: "error", message: "Genie hit a problem. Please try again." });
      }
    }
    res.end();
  });

  return r;
}
