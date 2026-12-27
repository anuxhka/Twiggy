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
import { KNOWN_ALLERGENS, type Diet, type UserProfile } from "./profile.js";

export interface DishFacts {
  id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

const MEAT_WORDS = /\b(chicken|mutton|lamb|fish|prawns?|crab|shrimp|keema|meat|beef|pork|seafood|kebab)\b/i;
const EGG_WORDS = /\b(egg|eggs|omelette?|anda)\b/i;
// Jain food excludes onion, garlic, root vegetables and sprouts. Restaurant "butter
// masala" gravy is onion-garlic based.
const JAIN_UNSAFE_WORDS = /\b(onion|pyaa?z|garlic|lehsun|aloo|potato|carrot|gajar|beetroot|radish|mooli|ginger|adrak|mushroom|sprouts?|butter masala|pav bhaji|vada pav|dabeli|samosa|kachori)\b/i;

/** Allergen -> words in a dish name that strongly suggest it. */
const ALLERGEN_NAME_HINTS: Record<string, RegExp> = {
  peanut: /peanut|groundnut|chikki|kung pao/i,
  tree_nut: /cashew|kaju|almond|badam|walnut|pista|pistachio|butter chicken|butter masala|korma|shahi/i, // restaurant makhani/korma gravies use cashew paste
  // Recipe knowledge on top of the dataset's labels (it only adds blocks, never removes):
  // biryani and rogan josh often have yogurt; puri/papdi are wheat, sev can be; Indo-Chinese
  // batters and soy sauce contain wheat.
  dairy: /paneer|butter|cheese|ghee|cream|curd|dahi|lassi|malai|makhani|kheer|rasmalai|custard|biryani|rogan josh|raita|kulfi|gulab jamun|rasgulla/i,
  gluten: /naan|roti|paratha|bhature|noodle|pav\b|bread|maida|pasta|kathi roll|puri|papdi|\bsev\b|samosa|kachori|manchurian|kung pao|chilli (paneer|chicken)|soy sauce|jalebi/i,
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
      // Names that give away onion, garlic, root vegetables or sprouts, whatever the label says.
      if (JAIN_UNSAFE_WORDS.test(dish.name)) return `${dish.name} is not Jain-friendly (onion, garlic, root vegetables or sprouts)`;
      if (!dish.jain_friendly) return `${dish.name} is not Jain-friendly (may contain onion, garlic or root vegetables)`;
      return null;
  }
}

// Other foods, by the names Indian menus use for them ("Aloo Paratha" for someone allergic
// to potato), and the dishes that are made of them by definition. Only what is certain
// enough to refuse; for all of these the preview still says menus don't list them.
const BRINJAL = /brinjal|baingan|eggplant|aubergine/i;
const OTHER_FOOD_HINTS: Record<string, RegExp> = {
  potato: /potato|\baloo\b|\balu\b|masala dosa|vada pav|pav bhaji|dabeli|pani puri/i,
  chilli: /chill?[iy]|mirchi|schezwan|kung pao/i,
  chickpea: /chickpea|chole|chana|besan|vada pav/i,
  lentil: /lentil|\bda+l\b|sambar|\bidli|dosa|medu vada|khichdi/i,
  kidney_bean: /kidney bean|rajma|dal makhani/i,
  rice: /\brice\b|chawal|biryani|\bidli|dosa|khichdi|thali/i,
  brinjal: BRINJAL, eggplant: BRINJAL, aubergine: BRINJAL,
  onion: /onion|pyaz/i, garlic: /garlic|lehsun/i, coconut: /coconut|nariyal/i, corn: /\bcorn\b|maize|makka/i,
  mutton: /mutton|rogan josh|\blamb\b/i, lamb: /mutton|rogan josh|\blamb\b/i, meat: /chicken|mutton|rogan josh|\blamb\b/i,
  chocolate: /chocolate|cocoa|brownie/i, cumin: /cumin|jeera/i, citrus: /lemon|lime|orange/i,
  ...Object.fromEntries(["banana", "apple", "mango", "grape", "pomegranate"].map((f) => [f, new RegExp(`${f}|fruit custard`, "i")])), tomato: /tomato|tamatar|butter chicken|butter masala|pav bhaji/i,
};

/** For an allergen we have no hint list for (e.g. "coconut"), match the word itself in the dish name. */
function nameMentions(allergen: string, dishName: string): boolean {
  if (Object.hasOwn(OTHER_FOOD_HINTS, allergen)) return OTHER_FOOD_HINTS[allergen]!.test(dishName);
  const word = allergen.replace(/_/g, " ").trim();
  if (word.length < 3) return false;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The whole word: an allergen starting "but…" must not block every Butter Chicken. Sizes in brackets aren't food.
  return new RegExp(`\\b${escaped}(?:e?s)?\\b`, "i").test(dishName.replace(/\s*\([^)]*\)/g, ""));
}

/**
 * Can Twiggy check for this allergen at all? Only where menus say: the dataset labels
 * seven, and fish dishes are named as such. For anything else ("sesame", "coconut") a
 * dish is refused only if its name mentions the word, which proves nothing about the rest.
 */
export const canVerifyAllergen = (allergen: string) => (KNOWN_ALLERGENS as readonly string[]).includes(allergen) || allergen === "fish";

export function allergenConflicts(userAllergens: string[], dish: DishFacts): string[] {
  return userAllergens.filter(
    // hasOwn: an allergen typed as "constructor" must not find Object's own members here.
    (a) => dish.allergens.includes(a) || (Object.hasOwn(ALLERGEN_NAME_HINTS, a) ? ALLERGEN_NAME_HINTS[a]!.test(dish.name) : nameMentions(a, dish.name)),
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
    // "Contains" when the label or the name says so; "may contain" when it is our caution
    // (a usual recipe, or prawns for someone allergic to fish).
    const certain = dish.allergens.includes(a) || nameMentions(a, dish.name);
    reasons.push(`${dish.name} ${certain ? "contains" : "may contain"} ${a.replace("_", " ")}, which is in your allergen list`);
  }
  const diet = dietViolation(user.diet, dish);
  if (diet) {
    codes.push("DIET");
    reasons.push(diet);
  }
  return { allowed: codes.length === 0, codes, reasons };
}
