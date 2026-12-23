import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentWeather, moodOf, WEATHER_FOOD_HINT } from "../server/domain/weather.js";
import { mealAt, suggestionChips } from "../server/domain/suggestions.js";
import { findUngroundedDishes } from "../server/agent/grounding.js";

const dishNames: string[] = JSON.parse(readFileSync(new URL("../data/dishes.json", import.meta.url), "utf8")).map((d: { name: string }) => d.name);

afterEach(() => vi.unstubAllGlobals());

describe("weather", () => {
  it("maps weather codes and temperature to a mood", () => {
    expect(moodOf(61, 24)).toBe("rainy"); // rain
    expect(moodOf(95, 30)).toBe("rainy"); // thunderstorm
    expect(moodOf(0, 36)).toBe("hot");
    expect(moodOf(1, 14)).toBe("cold");
    expect(moodOf(2, 24)).toBe("pleasant");
  });

  it("parses Open-Meteo's response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ current: { temperature_2m: 23.6, weather_code: 63 } }))));
    expect(await currentWeather(1.11, 2.22)).toEqual({ temperatureC: 24, summary: "light rain", mood: "rainy" });
  });

  it("returns null instead of failing when the weather service is down", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    expect(await currentWeather(3.33, 4.44)).toBeNull();
  });

  it("weather hints only mention dishes Twiggy sells", () => {
    for (const hint of Object.values(WEATHER_FOOD_HINT)) expect(findUngroundedDishes(hint, dishNames)).toEqual([]);
  });
});

describe("suggestion chips", () => {
  it("lead with weather ideas, then the meal, then the usual", () => {
    const chips = suggestionChips("evening snacks", { temperatureC: 22, summary: "light rain", mood: "rainy" });
    expect(chips[0]).toMatch(/raining/);
    expect(chips).toContain("What's my usual?");
    expect(chips.length).toBeLessThanOrEqual(5);
  });
  it("work without weather", () => {
    expect(suggestionChips("lunch", null)[0]).toMatch(/Lunch/);
  });
  it("pick the meal by IST time", () => {
    expect(mealAt(new Date("2026-12-22T02:30:00Z"))).toBe("breakfast"); // 08:00 IST
    expect(mealAt(new Date("2026-12-22T15:00:00Z"))).toBe("dinner"); // 20:30 IST
  });
});

describe("suggestion chips fit what can be ordered", () => {
  it("leaves out a chip nothing fits, and keeps the rest", () => {
    const noBiryani = suggestionChips("lunch", { temperatureC: 22, summary: "light rain", mood: "rainy" }, (need) => need.word !== "biryani");
    expect(noBiryani.join("|")).not.toMatch(/biryani/i);
    expect(noBiryani).toContain("It's raining: hot chaat under ₹200");
    expect(noBiryani.at(-1)).toBe("What's my usual?");
    const nothing = suggestionChips("late-night bites", null, () => false);
    expect(nothing).toEqual(["A quick late-night bite", "What's my usual?"]);
  });
});
