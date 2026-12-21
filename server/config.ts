// All runtime settings come from environment variables, read once here.
const num = (v: string | undefined, fallback: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : fallback);

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL || undefined,
  publicBaseUrl: process.env.PUBLIC_BASE_URL || "http://localhost:3000",

  tokenTtlDays: num(process.env.TOKEN_TTL_DAYS, 30),
  confirmationTtlSeconds: num(process.env.CONFIRMATION_TTL_SECONDS, 300),
  /** Orders above this total need a second, explicit confirmation. */
  highValueThreshold: num(process.env.HIGH_VALUE_THRESHOLD, 2000),
  /** 1 = real time, 10 = ten times faster. */
  simSpeed: num(process.env.SIM_SPEED, 10),

  llm: {
    baseUrl: process.env.LLM_BASE_URL || undefined,
    apiKey: process.env.LLM_API_KEY || "",
    model: process.env.LLM_MODEL || "gemini-2.5-flash",
    priceInputPerM: num(process.env.LLM_PRICE_INPUT_PER_M, 0.3),
    priceOutputPerM: num(process.env.LLM_PRICE_OUTPUT_PER_M, 2.5),
  },
};

export type Config = typeof config;
