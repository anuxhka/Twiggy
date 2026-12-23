import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findUngroundedDishes } from "../server/agent/grounding.js";

const dishNames: string[] = JSON.parse(readFileSync(new URL("../data/dishes.json", import.meta.url), "utf8")).map((d: { name: string }) => d.name);
const check = (text: string) => findUngroundedDishes(text, dishNames);

describe("grounding check: dishes Twiggy doesn't sell", () => {
  it.each([
    ["Would you like to try a delicious chicken fried rice or veg fried rice instead?", ["chicken fried rice", "veg fried rice"]],
    ["How about a paneer tikka roll, a cheesy margherita or a burger?", ["paneer tikka roll", "cheesy margherita", "burger"]],
    ["How about a delicious chicken curry or mutton curry instead?", ["chicken curry", "mutton curry"]],
  ])("flags invented dishes in: %s", (text, expected) => {
    expect(check(text).sort()).toEqual([...expected].sort());
  });

  it.each([
    "**Sweet Corner 85**\n- 1 x Mysore Masala Dosa (Regular) — ₹272\n\nShall I place this order? (yes/no)",
    "We have Paneer Butter Masala and Kadai Paneer from Masala Kitchen 17, or Chilli Paneer options.",
    "Would you fancy some comforting North Indian curries, a rich Biryani, or some South Indian dishes?",
    "I couldn't find egg fried rice for you, but Schezwan Fried Rice and Veg Hakka Noodles are available.",
    "Your Hyderabadi Chicken Biryani (Large) from Grill Darbar 108 will arrive in 39 minutes.",
    "Order from Dosa Point 38 or Biryani Express 31? Both have hot chaat and dosas.",
    "Butter Chicken, Dal Makhani and Gulab Jamun are on their way!",
  ])("accepts grounded text: %s", (text) => {
    expect(check(text)).toEqual([]);
  });
});

// Round 2 (23 Dec): misses and false flags found by testing against the real dataset.
const restaurantNames: string[] = JSON.parse(readFileSync(new URL("../data/restaurants.json", import.meta.url), "utf8")).map((r: { name: string }) => r.name);
const full = (text: string) => findUngroundedDishes(text, dishNames, restaurantNames);

describe("grounding check: invented dishes it used to miss", () => {
  it.each([
    "How about Gobi Manchurian?", "Try the Dragon Chicken!", "Chicken 65 is popular here.", "Get a Chicken Lollipop.",
    "A Plain Dosa would be light.", "Dal Tadka with Jeera Rice?", "Add a Mango Lassi?", "And a Masala Chai to finish.",
    "Paneer Tikka is a great starter.", "Ghee Roast Dosa is their best.",
  ])("flags: %s", (text) => {
    expect(full(text)).not.toEqual([]);
  });
});

describe("grounding check: correct replies it used to flag", () => {
  it.each([
    "Masala Dosa\nIdli Sambar\nMedu Vada",
    "Twiggy doesn't sell pizza or burgers, but we have Pav Bhaji.",
    "That will be a piece of cake!",
    "Sorry, there's no sushi on Twiggy.",
    "I couldn't find any chicken biryani. Would you like some North Indian Butter Chicken (₹286) instead?",
    "Order from Biryani Express 31: Gulab Jamun.",
    "I'd suggest the Jeera Rice (Regular) from Tadka Cafe 73, or the Chole Bhature (Large).",
  ])("accepts: %j", (text) => {
    expect(full(text)).toEqual([]);
  });
});
