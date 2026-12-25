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

// Senior review (24 Dec): a negative word anywhere used to switch the check off for the clause.
describe("grounding check: negatives that aren't denials", () => {
  it.each([
    "You can't go wrong with Chicken Fried Rice.", "Why not try the Gobi Manchurian?", "Don't miss the Cheesy Margherita Pizza!",
    "You won't regret the Mutton Korma.", "It's not far, and their Paneer Tikka Roll is great.",
  ])("still flags: %s", (text) => {
    expect(full(text)).not.toEqual([]);
  });
  it.each([
    "Twiggy doesn't sell pizza, but Pav Bhaji is close.", "I couldn't find chicken fried rice near you.", "Sorry, there is no garlic naan on the menu.",
    "Mango Lassi isn't available on Twiggy.", "We don't have burgers. How about a Chicken Kathi Roll?", "I can't add Prawn Curry: it contains shellfish.",
  ])("a denial is not a suggestion: %s", (text) => {
    expect(full(text)).toEqual([]);
  });
  it.each([
    "Chaat Hub 1's Mysore Masala Dosa is their best seller.", "I've added Paneer Biryani Regular from Tiffin Express 76.",
    "Biryani Express 31's Rasmalai Combo arrives in 30 minutes.", "The Veg Thali Coastal is filling.",
  ])("real names aren't flagged: %s", (text) => {
    expect(full(text)).toEqual([]);
  });
});

// Senior review, third visit: "no" and "never" are denials only in a denial.
describe("grounding check: 'no' and 'never' outside a denial", () => {
  it.each(["You'll never regret the Mutton Korma.", "No doubt the Gobi Manchurian is their best.", "Add a Mango Lassi at no extra cost."])("still flags: %s", (text) => {
    expect(full(text)).not.toEqual([]);
  });
  it.each([
    "Here are some Chicken Options: Butter Chicken and Chettinad Chicken.", "Dosa Junction has Butter Chicken.",
    "There are no biryanis near you right now.", "We have no Paneer Tikka Roll on the menu.", "No garlic naan available here, sorry.",
  ])("not flagged: %s", (text) => {
    expect(full(text)).toEqual([]);
  });
});

// Fourth review (24 Dec): a denial covers the food it names, not the whole sentence.
describe("grounding check: what a denial covers", () => {
  it.each([
    "There's no better comfort food than Chicken Fried Rice.", "I have no doubt you'll love the Chicken Fried Rice.", "You can't get enough of the Cheesy Pizza.",
    "The Chicken Fried Rice has no peanuts and no dairy so it is safe for you.", "I found no allergens in the Chicken Fried Rice.", "Butter Naan is not available but Garlic Naan is a great pick.",
    "Why not Chicken Fried Rice?", "Why not the Garlic Naan tonight?", "Instead of pizza, how about Chicken Fried Rice?",
    "If you don't see anything you like I can add a Butter Naan.", "There are no peanuts in the Chicken Lollipop.",
  ])("still flags: %s", (text) => {
    expect(full(text)).not.toEqual([]);
  });
  it.each([
    "I'd suggest Chicken Biryani from Biryani Express.", "A veg biryani would suit you: Veg Dum Biryani at ₹220.", "Instead of pizza, how about a Masala Dosa?", "Rather than Chicken Fried Rice, try Jeera Rice.", "Not pizza, but Masala Dosa is close.", "Why not Masala Dosa?", "We don't have pizza or garlic pasta.", "Sorry, Mango Lassi and Butter Naan are not available.",
  ])("not flagged: %s", (text) => {
    expect(full(text)).toEqual([]);
  });
});
