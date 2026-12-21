// User profile types and input normalisation. Diets and allergens arrive from
// forms, the eval endpoint and LLMs in many spellings; everything downstream
// (guardrails especially) only ever sees the canonical form produced here.
import { z } from "zod";
import { CITY_NAMES, findLocality, normalizeCity } from "./cities.js";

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
  address: { line: string; locality: string; lat: number; lng: number };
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
  peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut",
  "tree nut": "tree_nut", "tree nuts": "tree_nut", treenut: "tree_nut", treenuts: "tree_nut",
  cashew: "tree_nut", almond: "tree_nut", walnut: "tree_nut", pistachio: "tree_nut",
  milk: "dairy", lactose: "dairy",
  wheat: "gluten", eggs: "egg", soya: "soy", soybean: "soy",
  prawn: "shellfish", prawns: "shellfish", shrimp: "shellfish", crab: "shellfish",
};

export function normalizeAllergen(input: string): string {
  const key = input.trim().toLowerCase().replace(/-/g, " ");
  return ALLERGEN_ALIASES[key] ?? key.replace(/\s+/g, "_");
}

export function normalizeAllergens(list: string[]): string[] {
  // "nuts" is ambiguous, so it blocks both kinds: the safe reading.
  const expanded = list.flatMap((a) => (/^nuts?$/i.test(a.trim()) ? ["peanut", "tree_nut"] : [a]));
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
});
export type ProfileInput = z.infer<typeof profileInputSchema>;

/** Turns validated input into the columns we store. */
export function resolveAddress(input: ProfileInput) {
  const locality = findLocality(input.city, input.locality);
  const line = input.address_line?.length ? input.address_line : `${locality.name}, ${input.city}`;
  return { line, lat: locality.lat, lng: locality.lng, locality: locality.name };
}
