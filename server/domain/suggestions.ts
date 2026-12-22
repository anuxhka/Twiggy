// Suggestion chips for the chat's start screen, from the time of day (IST)
// and the weather at the user's locality. Each chip is a message the user can
// send to Genie with one tap. Kept free of meat words, so they suit every diet.
import type { UserProfile } from "./profile.js";
import { currentWeather, type Weather } from "./weather.js";

export type Meal = "breakfast" | "lunch" | "evening snacks" | "dinner" | "late-night bites";

export function mealAt(now: Date): Meal {
  const h = Number(now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", hour12: false }));
  if (h >= 5 && h < 11) return "breakfast";
  if (h >= 11 && h < 16) return "lunch";
  if (h >= 16 && h < 19) return "evening snacks";
  if (h >= 19 && h < 23) return "dinner";
  return "late-night bites";
}

const MEAL_CHIPS: Record<Meal, string[]> = {
  breakfast: ["A quick South Indian breakfast under ₹200", "Something light and healthy"],
  lunch: ["Lunch under ₹300 that arrives in 30 minutes", "A filling biryani"],
  "evening snacks": ["A spicy evening snack", "Chaat that arrives fast"],
  dinner: ["Dinner under ₹400", "Something top rated"],
  "late-night bites": ["Something sweet under ₹150", "A quick late-night bite"],
};

export function suggestionChips(meal: Meal, weather: Weather | null): string[] {
  const chips: string[] = [];
  if (weather?.mood === "rainy") chips.push("It's raining: hot chaat under ₹200", "A steaming biryani for this weather");
  if (weather?.mood === "hot") chips.push("Something light and cooling", "A cold dessert under ₹150");
  if (weather?.mood === "cold") chips.push("Something warm and comforting", "Hot dal and rice");
  chips.push(...MEAL_CHIPS[meal]);
  chips.push("What's my usual?");
  return [...new Set(chips)].slice(0, 5);
}

export async function suggestionsFor(user: UserProfile, now = new Date()) {
  const weather = await currentWeather(user.address.lat, user.address.lng);
  const meal = mealAt(now);
  return {
    meal,
    weather: weather ? { ...weather, place: `${user.address.locality}, ${user.city}` } : null,
    chips: suggestionChips(meal, weather),
  };
}
