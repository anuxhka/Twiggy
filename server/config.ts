// All runtime settings come from environment variables, read once here.
const num = (v: string | undefined, fallback: number) => {
  const n = Number(v?.trim());
  return v?.trim() && Number.isFinite(n) ? n : fallback;
};
/** A positive number, else the default: 0 or a negative TTL, threshold or speed breaks the app. */
const positive = (v: string | undefined, fallback: number) => {
  const n = num(v, fallback);
  return n > 0 ? n : fallback;
};
const positiveInt = (v: string | undefined, fallback: number) => Math.round(positive(v, fallback)) || fallback;

export const config = {
  port: positiveInt(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL || undefined,

  tokenTtlDays: positiveInt(process.env.TOKEN_TTL_DAYS, 30), // a whole number: make_interval(days => ...) needs one
  confirmationTtlSeconds: positive(process.env.CONFIRMATION_TTL_SECONDS, 300),
  /** Orders above this total need a second, explicit confirmation. */
  highValueThreshold: positive(process.env.HIGH_VALUE_THRESHOLD, 2000),
  /** Speed-up for cooking and travel after the real-time first minute (see simulator.ts). 1 = real time. */
  simSpeed: positive(process.env.SIM_SPEED, 10),

  llm: {
    // Empty means Gemini's OpenAI-compatible endpoint, matching the default model below.
    // (Left undefined, the OpenAI SDK would send a Gemini model name to api.openai.com.)
    baseUrl: process.env.LLM_BASE_URL?.trim() || "https://generativelanguage.googleapis.com/v1beta/openai/",
    apiKey: process.env.LLM_API_KEY || "",
    model: process.env.LLM_MODEL || "gemini-3.5-flash-lite",
    priceInputPerM: num(process.env.LLM_PRICE_INPUT_PER_M, 0.3),
    priceOutputPerM: num(process.env.LLM_PRICE_OUTPUT_PER_M, 2.5),
    /** Give up on the model if it sends nothing for this long, before or during a reply. */
    timeoutMs: positive(process.env.LLM_TIMEOUT_MS, 30_000),
    /** Average gap between LLM requests in ms, for free-tier rate limits (4500 = at most 13 a minute, back to back if needed). 0 = no limit. */
    minIntervalMs: num(process.env.LLM_MIN_INTERVAL_MS, 0),
  },
};

export type Config = typeof config;
