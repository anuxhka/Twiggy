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
