import { describe, expect, it } from "vitest";
import OpenAI from "openai";
import { isBlip, nextStart, suggestedDelayMs, withRetries } from "../server/agent/llm.js";

// The bug this guards against: "retry in 12h23m55s" (a daily quota) was read as
// "wait 55 seconds", so the client kept retrying instead of failing fast.
describe("LLM retry delay parsing", () => {
  it("reads seconds, and hours+minutes+seconds (the daily-quota case)", () => {
    expect(suggestedDelayMs("Please retry in 46.88s.")).toBe(46880);
    expect(suggestedDelayMs("Please retry in 12h23m55.446s.")).toBe(Math.ceil((12 * 3600 + 23 * 60 + 55.446) * 1000));
    expect(suggestedDelayMs("model overloaded")).toBeNull();
  });
});

describe("LLM pacing", () => {
  /** Start times of `n` calls all wanted at time 0, at 4500 ms average (13 a minute). */
  const run = (n: number, interval = 4500) => {
    const starts: number[] = [];
    for (let i = 0; i < n; i++) starts.push(nextStart(starts, 0, interval));
    return starts;
  };
  it("lets one order's calls run back to back", () => {
    expect(run(4)).toEqual([0, 0, 0, 0]);
  });
  it("never starts more than a minute's worth in any 60 seconds", () => {
    const starts = run(40);
    for (const t of starts) expect(starts.filter((s) => s >= t && s < t + 60_000).length).toBeLessThanOrEqual(13);
    expect(starts[13]).toBe(60_000);
  });
  it("doesn't wait when old calls are more than a minute ago, or pacing is off", () => {
    expect(nextStart(Array(13).fill(0), 60_001, 4500)).toBe(60_001);
    expect(run(50, 0).every((t) => t === 0)).toBe(true);
  });
});

describe("one-off failures of the model call", () => {
  const failing = (...errors: unknown[]) => {
    let calls = 0;
    return { run: () => withRetries(async () => { const e = errors[calls++]; if (e) throw e; return "hello"; }), calls: () => calls };
  };
  const status = (n: number) => Object.assign(new Error(`${n}`), { status: n });

  it("a single server error or dropped connection is retried once, and the reply still arrives", async () => {
    for (const e of [status(500), status(502), new OpenAI.APIConnectionError({ message: "socket hang up" })]) {
      const t = failing(e);
      expect(await t.run()).toBe("hello");
      expect(t.calls()).toBe(2);
    }
  });
  it("but only once, and never for a mistake in the request or a timeout", async () => {
    const twice = failing(status(500), status(500));
    await expect(twice.run()).rejects.toThrow("500");
    expect(twice.calls()).toBe(2);
    const bad = failing(status(400));
    await expect(bad.run()).rejects.toThrow("400");
    expect(bad.calls()).toBe(1);
    expect(isBlip(new OpenAI.APIConnectionTimeoutError())).toBe(false);
  });
});
