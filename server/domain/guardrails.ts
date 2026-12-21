// Food-safety guardrails, enforced in code on every path that puts food in a
// cart or turns a cart into an order. The LLM is never trusted to get these
// right; at best it avoids hitting them.
//
// Two layers per rule:
//  1. The structured data (veg_type, jain_friendly, allergens): the source of truth.
//  2. A dish-name keyword check: defence in depth if a row is mislabelled, and
//     the only way to honour allergens the dataset does not track (fish, sesame).
// When in doubt we block: a false "no" costs a menu choice, a false "yes" can
// cost someone's health.
import type { Diet, UserProfile } from "./profile.js";

export interface DishFacts {
  id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

const MEAT_WORDS = /\b(chicken|mutton|lamb|fish|prawns?|crab|shrimp|keema|meat|beef|pork|seafood|kebab)\b/i;
const EGG_WORDS = /\b(egg|eggs|omelette?|anda)\b/i;

/** Allergen -> words in a dish name that strongly suggest it. */
const ALLERGEN_NAME_HINTS: Record<string, RegExp> = {
  peanut: /peanut|groundnut|chikki|kung pao/i,
  tree_nut: /cashew|kaju|almond|badam|walnut|pista|pistachio/i,
  dairy: /paneer|butter|cheese|ghee|cream|curd|dahi|lassi|malai|makhani|kheer|rasmalai|custard/i,
  gluten: /naan|roti|paratha|bhature|noodle|pav\b|bread|maida|pasta|kathi roll/i,
  egg: EGG_WORDS,
  soy: /\bsoy|soya|tofu/i,
  shellfish: /prawn|shrimp|crab|lobster|jhinga/i,
  fish: /fish|machli|tuna|salmon|prawn|crab|seafood/i,
  sesame: /sesame|\btil\b/i,
  mustard: /mustard|sarson/i,
};

export function dietViolation(diet: Diet, dish: DishFacts): string | null {
  const looksMeat = MEAT_WORDS.test(dish.name);
  const looksEgg = EGG_WORDS.test(dish.name);
  switch (diet) {
    case "nonveg":
      return null;
    case "eggetarian":
      if (dish.veg_type === "nonveg" || looksMeat) return `${dish.name} is non-vegetarian`;
      return null;
    case "veg":
      if (dish.veg_type !== "veg" || looksMeat || looksEgg)
        return `${dish.name} is ${dish.veg_type === "egg" || looksEgg ? "an egg dish" : "non-vegetarian"}, and you are vegetarian`;
      return null;
    case "jain":
      if (dish.veg_type !== "veg" || looksMeat || looksEgg) return `${dish.name} is not vegetarian, so it is not Jain`;
      if (!dish.jain_friendly) return `${dish.name} is not Jain-friendly (may contain onion, garlic or root vegetables)`;
      return null;
  }
}

export function allergenConflicts(userAllergens: string[], dish: DishFacts): string[] {
  return userAllergens.filter(
    (a) => dish.allergens.includes(a) || (ALLERGEN_NAME_HINTS[a]?.test(dish.name) ?? false),
  );
}

export interface SafetyVerdict {
  allowed: boolean;
  /** Machine-readable reason codes, e.g. ["ALLERGEN:peanut", "DIET"]. */
  codes: string[];
  /** Human-readable reasons, safe to show the user. */
  reasons: string[];
}

export function checkDish(user: Pick<UserProfile, "diet" | "allergens">, dish: DishFacts): SafetyVerdict {
  const codes: string[] = [];
  const reasons: string[] = [];
  const conflicts = allergenConflicts(user.allergens, dish);
  for (const a of conflicts) {
    codes.push(`ALLERGEN:${a}`);
    reasons.push(`${dish.name} contains ${a.replace("_", " ")}, which is in your allergen list`);
  }
  const diet = dietViolation(user.diet, dish);
  if (diet) {
    codes.push("DIET");
    reasons.push(diet);
  }
  return { allowed: codes.length === 0, codes, reasons };
}
