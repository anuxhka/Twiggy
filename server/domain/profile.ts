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
  /** "+919876543210", or "" for accounts made without one (older ones, the demo, test tokens). Only its owner sees it: never the model, MCP clients or group members. */
  phone: string;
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
// free") -> the allergen it means. A phrase can name several, and every match counts.
const ALLERGEN_ROOTS: [RegExp, string][] = [
  [/pea ?nut|ground ?nut|moongphali|mungfali|singdana|shengdana|मूंगफली|मूँगफली/, "peanut"],
  [/cashew|kaju|almond|badam|walnut|akhrot|\bpista|pistachio|hazel ?nut|pecan|macadamia|pine ?nut|brazil ?nut|tree ?nut|\bchestnut|dry ?fruits?|dried fruits?|काजू|बादाम|अखरोट|पिस्ता/, "tree_nut"],
  [/milk|lactose|dairy|ghee|paneer|butter|cream|curd|dahi|cheese|whey|casein|khoya|yogh?urt|mawa|malai|lassi|chaas|mozzarella|\bdoo?dh\b|\bdudh\b|\bvegan\b|दूध|पनीर|दही|मक्खन|घी/, "dairy"],
  [/wheat|maida|\batta\b|gluten|barley|\brye\b|semolina|suji|sooji|\brava\b|coeliac|celiac|\bgehun?\b|\bflour\b|\bbread\b|\bpasta\b|\bnoodles?\b|\bnaan\b|\broti\b|गेहूं|गेहूँ|मैदा/, "gluten"],
  [/\bsoy|soya|tofu|edamame|सोया/, "soy"],
  [/\beggs?\b|\beggless\b|\banda\b|\bande\b|\bvegan\b|अंडा|अंडे/, "egg"],
  [/prawn|shrimp|crab|lobster|shellfish|crustacean|jhinga|oyster|squid|mussel|\bclam|mollus[ck]|झींगा/, "shellfish"],
  [/\bfish|tuna|salmon|machli|machhi|anchov|मछली/, "fish"],
  [/sesame|\btil\b/, "sesame"],
  [/mustard|sarson/, "mustard"],
];
/**
 * Other foods people are allergic to or avoid. The dataset has no label for these, so
 * they are matched against dish names only, and the preview says they can't be checked.
 */
const OTHER_FOODS = `
water chestnut|curry leaf|bell pepper|black pepper|kidney bean|food colour|food color|artificial colour|gram flour
coconut|mushroom|onion|garlic|ginger|potato|tomato|brinjal|eggplant|aubergine|capsicum|pepper|chilli|chili|corn|maize|cornflour|celery|lupin
banana|mango|kiwi|strawberry|pineapple|papaya|avocado|citrus|lemon|lime|orange|apple|peach|plum|cherry|grape|melon|watermelon|berry|fig|date|pomegranate|jackfruit|guava
cinnamon|turmeric|cumin|clove|cardamom|coriander|fenugreek|methi|asafoetida|hing|saffron|nutmeg|spinach|beetroot|carrot|cauliflower|cabbage|broccoli|radish|cucumber|pumpkin|squash|okra|drumstick|tamarind
pea|chickpea|chana|lentil|dal|rajma|bean|urad|besan|gram|seed|rice|oat|quinoa|millet|jaggery|sugar|honey|chocolate|cocoa|coffee|tea|caffeine|vinegar|yeast|msg|ajinomoto|preservative|sulphite|sulfite|gelatin|alcohol
chicken|mutton|lamb|beef|pork|meat|duck
`.split(/[|\n]/).map((f) => f.trim()).filter(Boolean).sort((a, b) => b.split(" ").length - a.split(" ").length);
const FOOD_NAME: Record<string, string> = {
  nariyal: "coconut", kela: "banana", pyaz: "onion", pyaaz: "onion", pyaj: "onion", lehsun: "garlic", lahsun: "garlic", adrak: "ginger", aloo: "potato", aaloo: "potato", aalu: "potato", alu: "potato", batata: "potato", tamatar: "tomato", baingan: "brinjal",
  chili: "chilli", chilies: "chilli", chillies: "chilli", chilly: "chilli", chile: "chilli", mirchi: "chilli", mirch: "chilli", chana: "chickpea", chole: "chickpea", besan: "chickpea", gram: "chickpea",
  dal: "lentil", daal: "lentil", dals: "lentil", urad: "lentil", moong: "lentil", mung: "lentil", masoor: "lentil", toor: "lentil", tur: "lentil", arhar: "lentil", rajma: "kidney bean", chawal: "rice", maize: "corn", makka: "corn", jeera: "cumin", cocoa: "chocolate", imli: "tamarind",
};

// The whole entry says there is nothing to block.
const NOTHING = /^(n\s*[./]?\s*a\.?|n|none|nil|no|nope|nothing|-+|not applicable|not allergic( to anything)?|no (known )?(food )?allerg(y|ies|ens?))\.?$/;
// Two-word names that hide another allergen's word: "peanut butter" is not dairy,
// "chicken eggs" is not chicken, "butternut" is neither butter nor a nut.
const COMPOUNDS: [RegExp, string][] = [
  // Black, green, red and horse gram are lentils: urad, moong, toor, kulthi (plain gram is chickpea); shimla mirch is capsicum.
  [/\b(?:black|green|red|horse) grams?\b/g, "lentil"], [/\bshimla mirch\b/g, "capsicum"],
  [/\bshell fish/g, "shellfish"], [/\bsea foods?\b/g, "seafood"], [/\bbutternut( squash)?\b/g, "squash"], [/\bdou?ghnuts?\b|\bdonuts?\b/g, "flour"],
  [/\bwater chestnuts?\b/g, "waterchestnut"], [/\bcorn ?(?:flour|starch)\b/g, "corn"], [/\begg plants?\b/g, "eggplant"],
  [/\b(peanut|groundnut|almond|cashew|soy|soya|coconut|sesame|oat|rice|nut|gram|chickpea|corn)\s+(butter|milk|cream|cheese|curd|flour|oil|paste|sauce)\b/g, "$1"],
  [/\b(?:chicken|hens?|duck|quail)(?:'s)? eggs?\b/g, "egg"],
  [/\b(?:cows?|cow's|goats?|goat's|buffalo) (milk|cheese)\b/g, "$1"], [/\bice cream\b/g, "cream"],
  [/\b(soya?) beans?\b/g, "$1"], [/\b(mustard|sesame) seeds?\b/g, "$1"], [/\bto date\b/g, ""],
];
// A nut named with its kind ("tree nuts", "cashew nut") is that kind, not the umbrella word.
const NAMED_NUT = /(tree|pea|ground|cashew|pine|hazel|brazil|betel|areca|macadamia)[\s_-]*nuts?\b/g;
// One entry may list several: "milk & eggs", "Egg, Dairy", "peanuts. mushrooms".
const SEPARATORS = /[,;/&+|\n.:()]+|\band\b|\bor\b/;
// Words that show an unrecognised entry isn't the name of a food: "none that I know of",
// "not sure", "no special diet", "vegetarian", "null".
const NOT_A_FOOD = new RegExp(String.raw`(?:^|\s)(?:no|not|none|nil|nill|nothing|never|nah|nope|nahi|nahin|koi|kuch|zero|null|undefined|unknown|idk|don't|dont|doesn't|doesnt|can|cant|can't|` +
  String.raw`any|anything|everything|all|good|fine|ok|okay|sure|unsure|maybe|veg|vegetarian|nonveg|jain|eggetarian|spicy|oily|food|foods|diet|thanks?|restrictions?|issues?|problems?|true|false|yes|test|other|others|` +
  String.raw`severe|mild|special|regular|large|combo|coastal|i|i'm|im|my|that|this|with|without|about|please|allergy|allergies|allergic|intolerant|intolerance)(?=\s|$)`);

/** "strawberries" -> "strawberry", "tomatoes" -> "tomato", "curry leaves" -> "curry leaf"; "citrus" stays. */
const singularFood = (w: string) =>
  w.endsWith("ies") && w.length > 4 ? `${w.slice(0, -3)}y` : w.endsWith("leaves") ? `${w.slice(0, -3)}f` : /(?:o|ch|sh)es$/.test(w) ? w.slice(0, -2)
    : w.endsWith("s") && !/(?:ss|us)$/.test(w) && w.length > 3 ? w.slice(0, -1) : w;

/**
 * Every allergen one phrase names: the ones Twiggy tracks, then other foods. Words around
 * them ("severe", "since childhood", "disease") are ignored rather than taken for
 * allergens: an earlier version kept every leftover word, so "no special allergies"
 * blocked all dishes called "(Special)". A phrase with nothing recognised in it is kept
 * only if it looks like a food's name ("lupin", "xanthan gum"), and the preview then says
 * that it can't be checked.
 */
function allergensIn(piece: string, keepUnknown = true): string[] {
  const key = piece.trim().toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[-_]/g, " ").replace(/\s+/g, " ");
  if (!key) return [];
  if (ALLERGEN_ALIASES[key]) return [ALLERGEN_ALIASES[key]];
  const text = COMPOUNDS.reduce((t, [from, to]) => t.replace(from, to), key);
  const found: string[] = [];
  for (const [pattern, allergen] of ALLERGEN_ROOTS) if (pattern.test(text)) found.push(allergen);
  // Umbrella words block everything they cover, the safe reading: "nuts" could mean
  // peanuts or tree nuts; "seafood" covers fish and shellfish.
  if (/\bnuts?\b/.test(text.replace(NAMED_NUT, " "))) found.push("peanut", "tree_nut");
  if (/\bseafoods?\b/.test(text)) found.push("fish", "shellfish");
  let rest = ` ${text.replace(/[^\p{L}\p{M}' ]/gu, " ").split(/\s+/).filter(Boolean).map((w) => FOOD_NAME[w] ?? singularFood(w)).join(" ")} `.replace(/ waterchestnut /g, " water chestnut ");
  for (const food of OTHER_FOODS)
    if (rest.includes(` ${food} `)) {
      found.push(food.replace(/ /g, "_"));
      rest = rest.replaceAll(` ${food} `, " ");
    }
  if (found.length) return found;
  const name = rest.trim();
  const parts = name.split(" ");
  return keepUnknown && name && parts.length <= 3 && parts.every((w) => w.length >= 3) && !NOT_A_FOOD.test(key) ? [parts.join("_")] : [];
}

export function normalizeAllergens(list: string[]): string[] {
  const out: string[] = [];
  for (const entry of list) {
    if (NOTHING.test(entry.trim().toLowerCase())) continue;
    // An aside in brackets ("eggs (raw only)", "nuts (carries epipen)") adds only what is recognised.
    const asides: string[] = [];
    const main = entry.replace(/\(([^)]*)\)/g, (_m, inner: string) => (asides.push(inner), ", "));
    for (const piece of main.split(SEPARATORS)) out.push(...allergensIn(piece));
    for (const piece of asides.flatMap((a) => a.split(SEPARATORS))) out.push(...allergensIn(piece, false));
  }
  return [...new Set(out)];
}

/**
 * Allergens as stored, read with today's rules: an account saved as "chili" before that word
 * was understood is still protected. An entry the rules can't read is kept as it is.
 */
export const storedAllergens = (list: string[]): string[] =>
  [...new Set(list.flatMap((a) => { const now = normalizeAllergens([a]); return now.length ? now : [a]; }))];

/** Shared validation for sign-up, profile edits and the eval token endpoint. */
/** An Indian mobile number as people type it ("98765 43210", "+91-98765-43210", "098765...") -> "+919876543210". */
export function normalizePhone(input: string): string | null {
  const m = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(input.replace(/[\s().-]/g, ""));
  return m ? `+91${m[1]}` : null;
}

export const profileInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  // Optional only for the eval endpoint; people must give one (see phoneNeeded).
  phone: z.string().trim().max(30).transform((v, ctx) => {
    const p = v && normalizePhone(v);
    if (p === null) ctx.addIssue({ code: "custom", message: "Enter a 10-digit Indian mobile number, like 98765 43210" });
    return p ?? "";
  }).optional(),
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

/** Said to someone who signs up or saves a profile without a phone number. */
export const phoneNeeded = (): z.ZodError =>
  new z.ZodError([{ code: "custom", path: ["phone"], message: "Add your phone number: a 10-digit Indian mobile number, like 98765 43210", input: undefined }]);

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
