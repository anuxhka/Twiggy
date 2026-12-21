// POST /api/chat: one Genie turn, streamed to the browser as Server-Sent Events.
import { Router } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { runGenieTurn, type GenieEvent } from "../agent/genie.js";
import { llmConfigured } from "../agent/llm.js";
import { requireUser } from "./auth.js";

export function chatRouter(db: Db): Router {
  const r = Router();

  r.post("/chat", requireUser(db), async (req, res) => {
    const body = z.object({ message: z.string().trim().min(1).max(2000), session_id: z.string().uuid().optional() }).parse(req.body);
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    res.flushHeaders();
    const emit = (e: GenieEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);

    if (!llmConfigured()) {
      emit({ type: "error", message: "Genie is not configured on this server (missing LLM_API_KEY)." });
      res.end();
      return;
    }
    try {
      await runGenieTurn({ db, user: req.user!, sessionId: body.session_id, text: body.message, emit });
    } catch (err) {
      console.error("Genie turn failed", err);
      emit({ type: "error", message: "Genie hit a problem. Please try again." });
    }
    res.end();
  });

  return r;
}
