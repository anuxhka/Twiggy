// The price-limit gate: found by eval #34, where Genie dropped the user's
// "under 150" after "you choose" and ordered a ₹272 dish. A prompt rule did not
// fix it, so the limit is now remembered and enforced in code.
import { describe, expect, it } from "vitest";
import { parsePriceCap } from "../server/agent/intent.js";
import { gatePriceCap } from "../server/agent/genie.js";

describe("parsePriceCap", () => {
  it.each([
    ["a dessert under 150", 150],
    ["order something spicy under 300 that arrives in 30 minutes", 300],
    ["dinner below ₹400", 400],
    ["max rs. 250 please", 250],
    ["something within 1,200", 1200],
    ["kuch spicy veg chahiye 300 ke andar", 300],
    ["biryani 500 tak", 500],
  ])("'%s' -> %d", (text, cap) => {
    expect(parsePriceCap(text)).toBe(cap);
  });

  it.each(["chicken biryani for two", "order 10 paneer biryanis", "arrives in 30 minutes", "make it two"])("'%s' states no limit", (text) => {
    expect(parsePriceCap(text)).toBeNull();
  });
});

describe("gatePriceCap", () => {
  it("withholds a preview above the stated limit and asks to spend more", () => {
    const state = { turn: 2, priceCap: 150 };
    expect(gatePriceCap(state, 272)).toMatch(/PRICE_LIMIT.*₹272.*₹150/);
    expect(state).toMatchObject({ capQuestionAsked: true });
  });
  it("lets previews within the limit through", () => {
    expect(gatePriceCap({ turn: 1, priceCap: 150 }, 148)).toBeNull();
    expect(gatePriceCap({ turn: 1 }, 5000)).toBeNull(); // no limit stated
  });
});
