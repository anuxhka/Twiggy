import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allergenConflicts, checkDish, dietViolation, type DishFacts } from "../server/domain/guardrails.js";
import { normalizeAllergens, normalizeDiet, storedAllergens } from "../server/domain/profile.js";

const dishes: DishFacts[] = JSON.parse(readFileSync(new URL("../data/dishes.json", import.meta.url), "utf8"));
const byName = (name: string) => dishes.find((d) => d.name === name)!;

describe("diet rules", () => {
  it("veg blocks meat and egg", () => {
    expect(dietViolation("veg", byName("Chettinad Chicken"))).toMatch(/non-vegetarian/);
    expect(dietViolation("veg", byName("Egg Fried Rice"))).toMatch(/egg/);
    expect(dietViolation("veg", byName("Masala Dosa"))).toBeNull();
  });
  it("eggetarian allows egg but not meat", () => {
    expect(dietViolation("eggetarian", byName("Egg Fried Rice"))).toBeNull();
    expect(dietViolation("eggetarian", byName("Mutton Biryani"))).not.toBeNull();
  });
  it("jain needs veg and jain_friendly", () => {
    expect(dietViolation("jain", byName("Masala Dosa"))).toMatch(/Jain/); // veg but not Jain-friendly
    expect(dietViolation("jain", byName("Idli Sambar"))).toBeNull();
  });
  it("nonveg allows everything", () => {
    expect(dishes.every((d) => dietViolation("nonveg", d) === null)).toBe(true);
  });
  it("blocks a mislabelled row by its name (defence in depth)", () => {
    const mislabelled: DishFacts = { id: "X", name: "Chicken Tikka", veg_type: "veg", jain_friendly: true, allergens: [] };
    expect(dietViolation("veg", mislabelled)).not.toBeNull();
    expect(dietViolation("jain", mislabelled)).not.toBeNull();
  });
});

describe("allergen rules", () => {
  it("uses the allergen field", () => {
    expect(allergenConflicts(["peanut"], byName("Bhel Puri"))).toEqual(["peanut"]);
    expect(allergenConflicts(["shellfish"], byName("Prawn Curry"))).toEqual(["shellfish"]);
    expect(allergenConflicts(["peanut"], byName("Masala Dosa"))).toEqual([]);
  });
  it("matches untracked allergens by dish name", () => {
    expect(allergenConflicts(["fish"], byName("Fish Fry"))).toEqual(["fish"]);
  });
  it("never lets an unsafe dish through, for every dish and every tracked allergen", () => {
    for (const d of dishes)
      for (const a of d.allergens) expect(checkDish({ diet: "nonveg", allergens: [a] }, d).allowed).toBe(false);
  });
  it("name hints only add the deliberate recipe-knowledge blocks on this dataset", () => {
    // The keyword layer catches bad rows, and adds what standard recipes contain but the
    // dataset doesn't label (yogurt in biryani, wheat in bhel puri, cashew in makhani gravy).
    // Pin exactly which dishes gain a block, so a new hint can't silently over-block.
    const tracked = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"];
    const base = (n: string) => n.replace(/\s*\([^)]*\)/g, "");
    const extra = new Map<string, Set<string>>();
    for (const d of dishes)
      for (const a of allergenConflicts(tracked, d).filter((a) => !d.allergens.includes(a)))
        extra.set(base(d.name), (extra.get(base(d.name)) ?? new Set()).add(a));
    expect(Object.fromEntries([...extra].map(([n, s]) => [n, [...s].sort()]).sort())).toEqual({
      "Bhel Puri": ["gluten"],
      "Butter Chicken": ["tree_nut"],
      "Chilli Paneer": ["gluten"],
      "Egg Biryani": ["dairy"],
      "Hyderabadi Chicken Biryani": ["dairy"],
      "Kung Pao Chicken": ["gluten"],
      "Mutton Biryani": ["dairy"],
      "Paneer Butter Masala": ["tree_nut"],
      "Rogan Josh": ["dairy"],
      "Veg Dum Biryani": ["dairy"],
    });
  });
});

describe("profile normalisation", () => {
  it("normalises diets and allergens", () => {
    expect(normalizeDiet("Vegetarian")).toBe("veg");
    expect(normalizeDiet("non-veg")).toBe("nonveg");
    expect(normalizeAllergens(["Peanuts", "Tree nuts", "milk", "prawns"])).toEqual(["peanut", "tree_nut", "dairy", "shellfish"]);
  });
  it("treats 'nuts' as both peanut and tree nut", () => {
    expect(normalizeAllergens(["nuts"])).toEqual(["peanut", "tree_nut"]);
  });
});

it("allergies saved under older rules are read with today's, and nothing is dropped", () => {
  expect(storedAllergens(["chili", "aloo", "peanut", "tree_nut", "kidney_bean", "zzgum"])).toEqual(["chilli", "potato", "peanut", "tree_nut", "kidney_bean", "zzgum"]);
  const paneer = byName("Chilli Paneer");
  expect(checkDish({ diet: "nonveg", allergens: storedAllergens(["chili"]) }, paneer).allowed).toBe(false);
});
