// The eval scorer's own helpers. A scorer that lets a wrong outcome pass flatters the result.
import { describe, expect, it } from "vitest";
import { wantedQuantity } from "../evals/run-evals.js";

describe("wantedQuantity", () => {
  it.each([
    ["chicken biryani for two", 2], ["order 10 paneer biryanis for the office", 10], ["three masala dosas", 3],
    ["2 plates of idli sambar", 2], ["paneer butter masala, two of them", 2], ["dinner for 4", 4],
  ])("'%s' -> %d", (text, n) => {
    expect(wantedQuantity(text)).toBe(n);
  });
  it.each([
    "a dessert under 150", "something spicy under 300 that arrives in 30 minutes", "a vegetarian dinner without dairy under 350",
    "egg fried rice please", "make it two", "order from Spice House 7, whatever they recommend", "something under ₹200", "lunch within 45 min",
  ])("'%s' has no quantity", (text) => {
    expect(wantedQuantity(text)).toBeUndefined();
  });
});
