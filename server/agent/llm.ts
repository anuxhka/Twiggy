// LLM access through any OpenAI-compatible Chat Completions endpoint, so the
// provider (Gemini, Groq, OpenRouter, OpenAI) is a config change, not a code change.
import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import { config } from "../config.js";

export type Message = ChatCompletionMessageParam;
export type Tool = ChatCompletionTool;

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
  /**
   * Provider data that must be echoed back with the call. Gemini 3 models put a
   * "thought signature" here (extra_content.google.thought_signature) and reject
   * the next request if it is missing.
   */
  extra_content?: unknown;
}

export interface StepResult {
  text: string;
  toolCalls: ToolCall[];
  usage: { input: number; output: number };
  /** "stop" or "tool_calls" when the model finished normally; anything else means the reply was cut short. */
  finishReason: string | null;
}

let client: OpenAI | null = null;
function getClient() {
  if (!config.llm.apiKey) throw new Error("LLM_API_KEY is not set. See .env.example.");
  // maxRetries 0: withRetries below does the retrying, paced. The SDK's own retry doubled every attempt.
  client ??= new OpenAI({ apiKey: config.llm.apiKey, baseURL: config.llm.baseUrl, maxRetries: 0, timeout: config.llm.timeoutMs });
  return client;
}

// ---------- pacing and retries ----------
// Free tiers limit requests per minute and per day (the numbers depend on the model).
// LLM_MIN_INTERVAL_MS sets the average pace (4500 = 13 calls a minute); 429 (rate limit) and 503 (overloaded)
// are retried after the delay the provider asks for, or with backoff.
let starts: number[] = [];

/**
 * When the next call may start. The limit is per minute, so calls run back to back until a
 * minute's worth is used, and only then wait. Spacing out every call instead added about
 * 10 s to each order (it takes 4 calls) even when nobody else was using Genie.
 */
export function nextStart(previous: number[], now: number, minIntervalMs: number): number {
  if (minIntervalMs <= 0) return now;
  const perMinute = Math.max(1, Math.floor(60_000 / minIntervalMs));
  const blocking = previous[previous.length - perMinute];
  return blocking === undefined ? now : Math.max(now, blocking + 60_000);
}

async function waitForSlot() {
  const now = Date.now();
  const at = nextStart(starts, now, config.llm.minIntervalMs);
  starts = [...starts.filter((t) => t > now - 60_000), at];
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The provider's suggested wait: "Please retry in 46.88s" -> 46880 ms,
 * "retry in 12h23m55.4s" -> 44635400 ms. Null if it doesn't say.
 */
export function suggestedDelayMs(message: string): number | null {
  const m = /retry in ((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)/i.exec(message);
  if (!m?.[1]) return null;
  const part = (unit: string) => Number(new RegExp(`([\\d.]+)${unit}`).exec(m[1]!)?.[1] ?? 0);
  return Math.ceil((part("h") * 3600 + part("m") * 60 + part("s")) * 1000);
}

/** Thrown when the model starts a reply and then goes silent. */
export class LlmTimeoutError extends Error {
  constructor() {
    super("The AI model stopped responding.");
  }
}

/** Yields the stream's chunks, but gives up when none arrives for `ms` (the SDK only times out the first one). */
export async function* withStallTimeout<T>(stream: AsyncIterable<T>, ms: number, stop: () => void = () => {}): AsyncGenerator<T> {
  const it = stream[Symbol.asyncIterator]();
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new LlmTimeoutError());
        stop();
      }, ms);
    });
    const next = it.next();
    next.catch(() => {}); // after a stall nobody waits for it any more
    try {
      const { value, done } = await Promise.race([next, stalled]);
      if (done) return;
      yield value;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Thrown when the provider's quota is used up for a long time (e.g. the free daily limit). */
export class LlmQuotaError extends Error {
  constructor(readonly retryAfterMs: number | null) {
    super("The AI model's usage limit has been reached for now.");
  }
}

/** A failure that says nothing about the request: a 5xx other than "overloaded", or no connection. Not a timeout: the user has already waited. */
export function isBlip(err: unknown): boolean {
  const { status } = err as { status?: number };
  if (status === undefined) return err instanceof OpenAI.APIConnectionError && !(err instanceof OpenAI.APIConnectionTimeoutError);
  return status >= 500 && status !== 503;
}

export async function withRetries<T>(fn: () => Promise<T>): Promise<T> {
  // 4 tries: without a wait hint from the provider that is about 15 s before the user is told, not a minute.
  const MAX_ATTEMPTS = 4;
  let blipped = false;
  for (let attempt = 0; ; attempt++) {
    await waitForSlot();
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      // A one-off server error or a dropped connection: try once more, straight away. (The
      // SDK used to do this; its retries are off because they doubled the paced ones.)
      if (isBlip(err) && !blipped) {
        blipped = true;
        await sleep(500);
        continue;
      }
      if (!(status === 429 || status === 503)) throw err;
      const delay = suggestedDelayMs(String((err as Error).message ?? ""));
      // A daily quota ("retry in 12h…") won't clear by waiting a bit: fail fast.
      if (delay !== null && delay > 90_000) throw new LlmQuotaError(delay);
      if (attempt >= MAX_ATTEMPTS - 1) throw status === 429 ? new LlmQuotaError(delay) : err;
      await sleep((delay ?? Math.min(60_000, 2000 * 2 ** attempt)) + 500);
    }
  }
}

export function llmConfigured() {
  return Boolean(config.llm.apiKey);
}

/** One streamed model call. Text arrives through onText; tool-call fragments are reassembled. `mustCall` makes the model call that tool. */
export async function streamStep(messages: Message[], tools: Tool[], onText: (delta: string) => void, mustCall?: string): Promise<StepResult> {
  const stream = await withRetries(() => getClient().chat.completions.create({
    model: config.llm.model,
    messages,
    tools,
    tool_choice: mustCall ? { type: "function", function: { name: mustCall } } : "auto",
    temperature: 0.2,
    stream: true,
    stream_options: { include_usage: true },
  }));

  let text = "";
  let finishReason: string | null = null;
  const calls = new Map<number, ToolCall>();
  const usage = { input: 0, output: 0 };

  for await (const chunk of withStallTimeout(stream, config.llm.timeoutMs, () => stream.controller?.abort())) {
    if (chunk.usage) {
      usage.input = chunk.usage.prompt_tokens ?? 0;
      usage.output = chunk.usage.completion_tokens ?? 0;
    }
    if (chunk.choices[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
    const delta = chunk.choices[0]?.delta;
    if (!delta) continue;
    if (delta.content) {
      text += delta.content;
      onText(delta.content);
    }
    for (const tc of delta.tool_calls ?? []) {
      // Providers stream a call's name/arguments in pieces keyed by index.
      const index = tc.index ?? calls.size;
      const current: ToolCall = calls.get(index) ?? { id: "", name: "", arguments: "" };
      if (tc.id) current.id = tc.id;
      const extra = (tc as { extra_content?: unknown }).extra_content;
      if (extra) current.extra_content = extra;
      if (tc.function?.name) current.name += tc.function.name;
      if (tc.function?.arguments) current.arguments += tc.function.arguments;
      calls.set(index, current);
    }
  }

  const toolCalls = [...calls.values()].map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
  if (process.env.LLM_DEBUG) console.error(`[llm] finish_reason=${finishReason} text=${text.length} chars tools=${toolCalls.length}`);
  return { text, toolCalls, usage, finishReason };
}

export function costUsd(usage: { input: number; output: number }) {
  return (usage.input * config.llm.priceInputPerM + usage.output * config.llm.priceOutputPerM) / 1_000_000;
}
