// Grounding check for Genie's replies: does the text name a dish that Twiggy
// doesn't sell? (Eval transcripts showed suggestions like "chicken fried rice"
// or "a cheesy margherita", which are on no menu.)
//
// How it works:
//  1. Split the reply into clauses at line breaks and punctuation. Prices ("₹343")
//     and size notes ("(Large)") are removed first. A clause that denies or rules a
//     dish out ("Twiggy doesn't sell pizza") is not a suggestion, so it is skipped.
//  2. Rule A: in each clause, find runs of consecutive "food words" (words in real
//     dish names, plus common extras). A run with a dish word (rice, curry, dosa...)
//     must appear inside some real dish name.
//  3. Rule B: a run of Capitalised Words that contains a food word ("Gobi Manchurian",
//     "Chicken 65") names one specific dish, so it must be a FULL dish or restaurant
//     name, not just part of one ("Paneer Tikka" when only "Paneer Tikka Salad" exists).
// Pure function, unit-tested in tests/grounding.test.ts.

/** Words that make a run a dish (singular forms). */
const DISH_WORDS = new Set([
  "rice", "curry", "biryani", "noodle", "roll", "pizza", "margherita", "burger", "pasta", "sandwich", "wrap",
  "dosa", "idli", "vada", "tikka", "salad", "soup", "momo", "kebab", "thali", "chaat", "puri", "paratha",
  "naan", "roti", "khichdi", "cake", "brownie", "kulfi", "halwa", "jamun", "manchurian", "chowmein",
  "shawarma", "taco", "sushi", "korma", "pulao", "upma", "bhaji", "bhature", "custard", "samosa", "pakora",
  "chikki", "fry", "bowl", "sambar", "makhani", "josh", "chicken", "paneer", "masala", "dabeli", "pav",
  // Common dishes and drinks that are on no Twiggy menu, so a suggestion of them is invented.
  "lassi", "chai", "tea", "coffee", "uttapam", "fondue", "kofta", "kulcha", "raita", "kheer", "jalebi", "lollipop",
  "dal", "rasgulla", "barfi", "ladoo", "laddu", "payasam", "pongal", "appam", "stew", "haleem", "nihari", "kathi",
]);

/** Food words that are not in any Twiggy dish name but often appear in invented ones. */
const EXTRA_FOOD_WORDS = [
  "cheesy", "cheese", "garlic", "tandoori", "mushroom", "corn", "pepperoni", "mutton", "fish", "prawn", "egg", "veg",
  "fried", "butter", "ghee", "roast", "gobi", "aloo", "mango", "plain", "dragon", "chilli", "tadka",
];

/** Catalogue words that say nothing about the dish itself. */
const NOT_FOOD = new Set(["regular", "large", "combo", "special", "coastal", "and", "of"]);

/** Portion sizes, as they appear after a dish name. */
const SIZES = new Set(["regular", "large", "combo", "special", "coastal"]);

/** "Chicken Options", "Paneer Dishes": a kind of food, not the name of one dish. */
const GROUP_WORDS = new Set(["option", "options", "dishes", "items", "picks", "choices", "specials", "favourites", "favorites", "varieties", "menu", "meals", "plates", "recommendations", "suggestions"]);

/** Phrase boundaries besides punctuation. */
const BREAKS = new Set(["and", "or", "with", "from", "like", "plus", "but", "then", "also", "instead"]);

/**
 * "We don't sell pizza", "I couldn't find any chicken fried rice", "Mango Lassi isn't
 * available": the food named is being ruled out, not suggested. Only the food right after
 * (or before) the denial is skipped, never the whole sentence, which let through "There's
 * no doubt you'll love the Chicken Fried Rice".
 */
const DENIED_AFTER = new RegExp(
  [
    String.raw`\b(?:don't|doesn't|do not|does not|didn't|did not)\s+(?:currently\s+|actually\s+|really\s+)?(?:have|sell|serve|offer|carry|do|make|see|find|stock)`,
    String.raw`\b(?:can't|cannot|couldn't|could not|unable to|wasn't able to|not able to|won't|will not)\s+(?:find|see|get|locate|add|order|offer)`,
    // "Why not Chicken Fried Rice?" suggests it; "Instead of pizza, how about..." doesn't.
    String.raw`\b(?:no|neither|nor|without|(?<!\bwhy )not|instead of|rather than|in place of)`,
  ].join("|").replace(/^/, "(?:").concat(")$"),
);
const DENIED_BEFORE = /^(?:(?:is|are|was|were)\s+(?:not|currently not|no longer|un)\s*|(?:isn't|aren't|wasn't|weren't)\s+)(?:currently\s+)?(?:available|on\s+(?:the|our|any|their)?\s*menu|on twiggy|sold|served|offered|safe)|^(?:is|are)\s+(?:unavailable|out of stock)|^(?:unavailable|out of stock)/;
/** Words that may stand between a denial and the food it denies. */
const FILLERS = new Set(["any", "a", "an", "the", "some", "such", "exact", "exactly", "matching", "more", "other", "specific", "your", "that", "those", "called", "named", "actual", "proper", "good", "plain"]);

const IDIOMS = /\b(piece of cake|cup of tea|bread and butter|spill the beans|in a nutshell)\b/gi;

/** Leading words before a Title Case dish name ("Try the Dragon Chicken"). */
const LEAD = new Set([
  "a", "an", "the", "your", "our", "their", "try", "get", "add", "how", "about", "order", "i", "we", "you", "it",
  "this", "that", "here", "some", "and", "or", "would", "shall", "fancy", "want", "have", "has",
]);

/** Folds plurals only for dish words ("curries" -> "curry", "dosas" -> "dosa"). */
function fold(word: string): string {
  if (DISH_WORDS.has(word)) return word;
  for (const s of [word.endsWith("ies") ? `${word.slice(0, -3)}y` : "", word.slice(0, -2), word.slice(0, -1)])
    if (s && DISH_WORDS.has(s)) return s;
  return word;
}

const NOT_NAME = /\([^)]*\)|₹\s?[\d,]+/g; // size notes and prices end a name
const clausesOf = (text: string) =>
  text
    .replace(IDIOMS, " ")
    .replace(NOT_NAME, " | ")
    .replace(/[*_`#]/g, " ")
    .split(/[\n\r]+|[.!?;:,()[\]|—–-]+\s|\s[—–-]\s|\s\|\s/);
const wordsOf = (seg: string) => seg.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(fold);

/** The clause with the food it rules out replaced by a break ("we don't sell pizza or pasta" -> "we don't sell | or |"). */
function withoutDenials(clause: string, foodWords: Set<string>): string {
  const tokens = clause.split(/\s+/).filter(Boolean);
  const plain = tokens.map((t) => fold(t.toLowerCase().replace(/\u2019/g, "'").replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "")));
  const isFood = (i: number) => foodWords.has(plain[i]!) && !BREAKS.has(plain[i]!);
  for (let i = 0; i < tokens.length; i++) {
    if (!isFood(i)) continue;
    let end = i;
    // The whole list: "pizza", "pizza or garlic pasta".
    while (end < tokens.length && (isFood(end) || (/^(?:or|and|nor)$/.test(plain[end]!) && end + 1 < tokens.length && isFood(end + 1)))) end++;
    let start = i;
    while (start > 0 && FILLERS.has(plain[start - 1]!)) start--;
    if (DENIED_AFTER.test(plain.slice(0, start).join(" ")) || DENIED_BEFORE.test(plain.slice(end).join(" "))) for (let k = i; k < end; k++) tokens[k] = "|";
    i = end;
  }
  return tokens.join(" ");
}

/**
 * Returns the dish phrases in `reply` that Twiggy doesn't sell (e.g. ["chicken fried
 * rice"]). An empty array means the reply is grounded. Restaurant names, when given,
 * count as known too ("Biryani Express 31").
 */
export function findUngroundedDishes(reply: string, dishNames: string[], restaurantNames: string[] = []): string[] {
  const catalogue = dishNames.map((n) => ` ${wordsOf(n).join(" ")} `);
  const restaurantText = restaurantNames.map((n) => ` ${wordsOf(n).join(" ")} `);
  const fullNames = new Set([
    ...dishNames.map((n) => wordsOf(n.replace(/\s*\([^)]*\)/g, "")).join(" ")),
    ...restaurantNames.map((n) => wordsOf(n).join(" ")),
    // People say "Dosa Junction" for "Dosa Junction 97".
    ...restaurantNames.map((n) => wordsOf(n).filter((w) => !/^\d+$/.test(w)).join(" ")),
  ]);
  const foodWords = new Set([...catalogue.flatMap((n) => n.trim().split(" ")), ...EXTRA_FOOD_WORDS, ...DISH_WORDS]);
  for (const w of NOT_FOOD) foodWords.delete(w);
  // A shortened name is fine if it keeps the dish's last word: "chicken biryani" for
  // Hyderabadi Chicken Biryani, "veg biryani" for Veg Dum Biryani. "Paneer Tikka" is not
  // short for Paneer Tikka Salad.
  const baseNames = [...new Set(dishNames.map((n) => wordsOf(n.replace(/\s*\([^)]*\)/g, "")).join(" ")))].map((n) => n.split(" "));
  const shortFor = (p: string) => {
    const w = p.split(" ");
    return w.length > 1 && baseNames.some((n) => n.at(-1) === w.at(-1) && w.reduce((at, x) => (at < 0 ? -1 : n.indexOf(x, at) < 0 ? -1 : n.indexOf(x, at) + 1), 0) > 0);
  };
  const known = (p: string) => catalogue.some((n) => n.includes(` ${p} `)) || restaurantText.some((n) => n.includes(` ${p} `)) || shortFor(p);

  const invented = new Set<string>();
  for (const raw of clausesOf(reply)) {
    const clause = withoutDenials(raw, foodWords);

    // Rule A: runs of food words with a dish word must appear in some dish name.
    let run: string[] = [];
    const flush = () => {
      if (run.some((w) => DISH_WORDS.has(w)) && !known(run.join(" "))) invented.add(run.join(" "));
      run = [];
    };
    for (const w of wordsOf(clause)) {
      if (foodWords.has(w) && !BREAKS.has(w)) run.push(w);
      else flush();
    }
    flush();

    // Rule B: a Title Case name with a food word must be a full dish or restaurant name.
    let caps: string[] = [];
    const flushCaps = () => {
      let w = caps.map((t) => t.toLowerCase().replace(/['’]s$/, "").replace(/[^a-z0-9]/g, "")).filter(Boolean).map(fold);
      // Drop leading words that aren't food: "Try the", and cuisine labels like "North Indian".
      while (w.length && (LEAD.has(w[0]!) || !foodWords.has(w[0]!))) w = w.slice(1);
      // A size written without brackets is still a size: "Paneer Biryani Regular".
      while (w.length > 1 && (SIZES.has(w.at(-1)!) || GROUP_WORDS.has(w.at(-1)!))) w = w.slice(0, -1);
      // Without restaurant names to compare against, only judge names made purely of food
      // words and numbers: "Masala Kitchen 17" is a restaurant, "Chicken 65" is a dish.
      const judge = restaurantNames.length > 0 || w.every((x) => foodWords.has(x) || /^\d+$/.test(x));
      if (judge && w.length >= 2 && w.some((x) => foodWords.has(x)) && !fullNames.has(w.join(" ")) && !shortFor(w.join(" "))) invented.add(w.join(" "));
      caps = [];
    };
    for (const t of clause.split(/\s+/).filter(Boolean)) {
      // "Chaat Hub 1's Mysore Masala Dosa": the possessive ends one name and the next begins.
      const owner = /['’]s$/.test(t);
      const bare = t.replace(/['’]s$/, "").replace(/[^A-Za-z0-9']/g, "");
      if (bare && /^[A-Z][a-zA-Z']*$|^\d+$/.test(bare)) caps.push(t);
      else flushCaps();
      if (owner) flushCaps();
    }
    flushCaps();
  }
  return [...invented];
}
