// User profile types and input normalisation. Diets and allergens arrive from
// forms, the eval endpoint and LLMs in many spellings; everything downstream
// (guardrails especially) only ever sees the canonical form produced here.
import { z } from "zod";
import { CITY_NAMES, findLocality, nearestCity, nearestLocality, normalizeCity } from "./cities.js";

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

/** Allergens tracked in the dataset. Others (e.g. "fish", "sesame") are kept and matched by dish name. */
export const KNOWN_ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  budget: number;
  city: string;
  /** `line` is the full delivery address; `flat` is its house/flat part, kept so it can be edited on its own. */
  address: { line: string; flat: string; locality: string; lat: number; lng: number };
  isEval: boolean;
}

export function normalizeDiet(input: string): Diet | null {
  const key = input.trim().toLowerCase().replace(/[\s_-]+/g, "");
  const map: Record<string, Diet> = {
    veg: "veg", vegetarian: "veg", jain: "jain",
    egg: "eggetarian", eggetarian: "eggetarian", eggitarian: "eggetarian",
    nonveg: "nonveg", nonvegetarian: "nonveg", all: "nonveg",
  };
  return map[key] ?? null;
}

const ALLERGEN_ALIASES: Record<string, string> = {
  __proto__: null as never, // no inherited keys, so typing "constructor" finds nothing
  peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut",
  "tree nut": "tree_nut", "tree nuts": "tree_nut", treenut: "tree_nut", treenuts: "tree_nut",
  cashew: "tree_nut", almond: "tree_nut", walnut: "tree_nut", pistachio: "tree_nut",
  milk: "dairy", lactose: "dairy",
  wheat: "gluten", eggs: "egg", soya: "soy", soybean: "soy",
  prawn: "shellfish", prawns: "shellfish", shrimp: "shellfish", crab: "shellfish",
  "shell fish": "shellfish", shellfishes: "shellfish", lobster: "shellfish",
  fishes: "fish", "sesame seeds": "sesame", til: "sesame",
};

// What people actually type ("cashews", "lactose intolerant", "wheat flour", "gluten
// free") -> the allergen it means. Checked in order; the first match wins.
const ALLERGEN_ROOTS: [RegExp, string][] = [
  [/peanut|groundnut|moongphali/, "peanut"],
  [/cashew|kaju|almond|badam|walnut|akhrot|pista|pistachio|hazelnut|pecan|macadamia|tree ?nut/, "tree_nut"],
  [/milk|lactose|dairy|ghee|paneer|butter|cream|curd|dahi|cheese|whey|casein|khoya/, "dairy"],
  [/wheat|maida|atta|gluten|barley|rye|semolina|suji|sooji|rava/, "gluten"],
  [/\bsoy|soya|tofu|edamame/, "soy"],
  [/\begg/, "egg"],
  [/prawn|shrimp|crab|lobster|shell ?fish|crustacean|jhinga/, "shellfish"],
  [/\bfish|tuna|salmon|machli/, "fish"],
  [/sesame|\btil\b/, "sesame"],
  [/mustard|sarson/, "mustard"],
];
// Words around an allergen that don't change which one it is.
const FILLER = /\b(allergy|allergies|allergic|to|intolerant|intolerance|products?|free|sensitivity|sensitive|flour|sauce|seeds?|nuts?|beans?|white|yolk|based|containing|items?)\b/g;

export function normalizeAllergen(input: string): string {
  const key = input.trim().toLowerCase().replace(/-/g, " ").replace(/\s+/g, " ");
  if (ALLERGEN_ALIASES[key]) return ALLERGEN_ALIASES[key];
  for (const [pattern, allergen] of ALLERGEN_ROOTS) if (pattern.test(key)) return allergen;
  // Something we don't track ("coconut"): keep the core word, singular, so it is matched
  // against dish names (guardrails.ts).
  const core = key.replace(FILLER, " ").replace(/\s+/g, " ").trim() || key;
  return core.replace(/(?<=[a-z]{3})(es|s)$/, "").replace(/\s+/g, "_");
}

export function normalizeAllergens(list: string[]): string[] {
  // Umbrella words block every allergen they cover: the safe reading.
  // "nuts" could mean peanuts or tree nuts; "seafood" covers fish and shellfish.
  const expanded = list.flatMap((a) => {
    if (/^nuts?$/i.test(a.trim())) return ["peanut", "tree_nut"];
    if (/^sea[\s_-]*foods?$/i.test(a.trim())) return ["fish", "shellfish"];
    return [a];
  });
  return [...new Set(expanded.map(normalizeAllergen).filter(Boolean))];
}

/** Shared validation for sign-up, profile edits and the eval token endpoint. */
export const profileInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  diet: z.string().transform((v, ctx) => {
    const d = normalizeDiet(v);
    if (!d) ctx.addIssue({ code: "custom", message: `diet must be one of ${DIETS.join(", ")}` });
    return d as Diet;
  }),
  allergens: z.array(z.string().max(40)).max(20).default([]).transform(normalizeAllergens),
  city: z.string().transform((v, ctx) => {
    const c = normalizeCity(v);
    if (!c) ctx.addIssue({ code: "custom", message: `city must be one of ${CITY_NAMES.join(", ")}` });
    return c as string;
  }),
  budget: z.coerce.number().int().min(50).max(100000).default(500),
  locality: z.string().max(80).optional(),
  address_line: z.string().trim().max(200).optional(),
  address_flat: z.string().trim().max(80).optional(),
  // The map pin. Optional so the eval endpoint and older clients still work.
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export type ProfileInput = z.infer<typeof profileInputSchema>;

/**
 * People ordering food must say where it goes: sign-up and profile edits need an address,
 * and a pin (if sent) must be somewhere Twiggy delivers in the chosen city. Only the eval
 * endpoint may leave the address out, because the organisers' contract has no such field.
 */
export const requireAddress = (input: ProfileInput, ctx: z.RefinementCtx) => {
  if ((input.address_line ?? "").length < 5)
    ctx.addIssue({ code: "custom", path: ["address_line"], message: "Add your delivery address so we know where to bring the food" });
  if ((input.lat == null) !== (input.lng == null))
    ctx.addIssue({ code: "custom", path: ["lat"], message: "Send both lat and lng, or neither" });
  else if (input.lat != null && input.city && nearestCity({ lat: input.lat, lng: input.lng! }) !== input.city)
    ctx.addIssue({ code: "custom", path: ["lat"], message: `That pin is outside the area Twiggy delivers to in ${input.city}` });
};

/** Turns validated input into the columns we store. */
export function resolveAddress(input: ProfileInput) {
  const flat = input.address_flat ?? "";
  if (input.lat != null && input.lng != null) {
    // A real pin: delivery times use it exactly, and the area is the one shown on the map.
    const locality = input.locality?.trim() || nearestLocality(input.city, { lat: input.lat, lng: input.lng }).name;
    return { line: input.address_line || `${locality}, ${input.city}`, flat, lat: input.lat, lng: input.lng, locality };
  }
  const locality = findLocality(input.city, input.locality);
  const line = input.address_line?.length ? input.address_line : `${locality.name}, ${input.city}`;
  return { line, flat, lat: locality.lat, lng: locality.lng, locality: locality.name };
}
