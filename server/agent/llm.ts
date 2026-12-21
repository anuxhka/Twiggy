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
}

export interface StepResult {
  text: string;
  toolCalls: ToolCall[];
  usage: { input: number; output: number };
}

let client: OpenAI | null = null;
function getClient() {
  if (!config.llm.apiKey) throw new Error("LLM_API_KEY is not set. See .env.example.");
  client ??= new OpenAI({ apiKey: config.llm.apiKey, baseURL: config.llm.baseUrl, maxRetries: 3, timeout: 60_000 });
  return client;
}

export function llmConfigured() {
  return Boolean(config.llm.apiKey);
}

/** One streamed model call. Text arrives through onText; tool-call fragments are reassembled. */
export async function streamStep(messages: Message[], tools: Tool[], onText: (delta: string) => void): Promise<StepResult> {
  const stream = await getClient().chat.completions.create({
    model: config.llm.model,
    messages,
    tools,
    tool_choice: "auto",
    temperature: 0.2,
    stream: true,
    stream_options: { include_usage: true },
  });

  let text = "";
  const calls = new Map<number, ToolCall>();
  const usage = { input: 0, output: 0 };

  for await (const chunk of stream) {
    if (chunk.usage) {
      usage.input = chunk.usage.prompt_tokens ?? 0;
      usage.output = chunk.usage.completion_tokens ?? 0;
    }
    const delta = chunk.choices[0]?.delta;
    if (!delta) continue;
    if (delta.content) {
      text += delta.content;
      onText(delta.content);
    }
    for (const tc of delta.tool_calls ?? []) {
      // Providers stream a call's name/arguments in pieces keyed by index.
      const index = tc.index ?? calls.size;
      const current = calls.get(index) ?? { id: "", name: "", arguments: "" };
      if (tc.id) current.id = tc.id;
      if (tc.function?.name) current.name += tc.function.name;
      if (tc.function?.arguments) current.arguments += tc.function.arguments;
      calls.set(index, current);
    }
  }

  const toolCalls = [...calls.values()].map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}` }));
  return { text, toolCalls, usage };
}

export function costUsd(usage: { input: number; output: number }) {
  return (usage.input * config.llm.priceInputPerM + usage.output * config.llm.priceOutputPerM) / 1_000_000;
}
