// Suggestion chips for the chat's start screen, from the time of day (IST)
// and the weather at the user's locality. Each chip is a message the user can
// send to Genie with one tap. Kept free of meat words, so they suit every diet, and
// limited to what the user can order where they are.
import type { Queryable } from "../db/client.js";
import { etaMinutes } from "./eta.js";
import { checkDish, type DishFacts } from "./guardrails.js";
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

/** What a chip needs to be worth tapping: a cuisine or a dish word, within a price. */
interface Need { cuisine?: string; word?: string; maxPrice?: number; maxEta?: number }
type Chip = [text: string, need?: Need];

const MEAL_CHIPS: Record<Meal, Chip[]> = {
  breakfast: [["A quick South Indian breakfast under ₹200", { cuisine: "South Indian", maxPrice: 200 }], ["Something light and healthy", { cuisine: "Healthy" }]],
  lunch: [["Lunch under ₹300 that arrives in 30 minutes", { maxPrice: 300, maxEta: 30 }], ["A filling biryani", { word: "biryani" }]],
  "evening snacks": [["A spicy evening snack"], ["Chaat that arrives fast", { word: "chaat" }]],
  dinner: [["Dinner under ₹400", { maxPrice: 400 }], ["Something top rated"]],
  "late-night bites": [["Something sweet under ₹150", { cuisine: "Desserts", maxPrice: 150 }], ["A quick late-night bite"]],
};
const WEATHER_CHIPS: Record<string, Chip[]> = {
  rainy: [["It's raining: hot chaat under ₹200", { word: "chaat", maxPrice: 200 }], ["A steaming biryani for this weather", { word: "biryani" }]],
  hot: [["Something light and cooling"], ["A cold dessert under ₹150", { cuisine: "Desserts", maxPrice: 150 }]],
  cold: [["Something warm and comforting"], ["Hot dal and rice", { word: "dal" }]],
};

/**
 * The chips for this meal and weather. With `canOrder`, a chip is left out when nothing
 * that fits it can be ordered (no biryani in this city, no dessert under ₹150 that suits
 * the user's allergies), so a tap never ends in "sorry, nothing like that here".
 */
export function suggestionChips(meal: Meal, weather: Weather | null, canOrder: (need: Need) => boolean = () => true): string[] {
  const chips = [...(WEATHER_CHIPS[weather?.mood ?? ""] ?? []), ...MEAL_CHIPS[meal]].filter(([, need]) => !need || canOrder(need)).map(([text]) => text);
  chips.push("What's my usual?");
  return [...new Set(chips)].slice(0, 5);
}

type MenuRow = DishFacts & { price: number; cuisine: string; prep_minutes: number; lat: number; lng: number };
// Open restaurants' dishes per city, loaded once (the catalogue is static seed data).
const menus = new Map<string, MenuRow[]>();

/** The chips this user can act on right now: something that fits each one can be ordered where they are. */
export async function chipsFor(db: Queryable, user: UserProfile, meal: Meal, weather: Weather | null): Promise<string[]> {
  if (!menus.has(user.city))
    menus.set(user.city, (await db.query<MenuRow>("SELECT d.*, r.cuisine, r.lat, r.lng FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = $1 AND r.is_open", [user.city])).rows);
  const mine = menus.get(user.city)!.filter((d) => checkDish(user, d).allowed);
  const canOrder = (need: Need) =>
    mine.some((d) =>
      (!need.cuisine || d.cuisine === need.cuisine) && (!need.word || new RegExp(`\\b${need.word}`, "i").test(d.name)) &&
      (need.maxPrice == null || d.price <= need.maxPrice) && (need.maxEta == null || etaMinutes(d.prep_minutes, d, user.address) <= need.maxEta));
  return suggestionChips(meal, weather, canOrder);
}

export async function suggestionsFor(db: Queryable, user: UserProfile, now = new Date()) {
  const weather = await currentWeather(user.address.lat, user.address.lng);
  const meal = mealAt(now);
  return {
    meal,
    weather: weather ? { ...weather, place: `${user.address.locality}, ${user.city}` } : null,
    chips: await chipsFor(db, user, meal, weather),
  };
}
