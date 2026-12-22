// Grounding check for Genie's replies: does the text name a dish that Twiggy
// doesn't sell? (Eval transcripts showed suggestions like "chicken fried rice"
// or "a cheesy margherita", which are on no menu.)
//
// How it works:
//  1. Split the reply into segments at punctuation and joining words (and, or...).
//  2. In each segment, find runs of consecutive "food words": words that appear in
//     real dish names, plus a few common extras like "cheesy" or "tandoori".
//  3. A run that contains a dish word (rice, curry, pizza...) is a dish phrase.
//     It must appear inside some real dish name, otherwise it is invented.
// Pure function, unit-tested in tests/grounding.test.ts.

/** Words that make a run a dish (singular forms). */
const DISH_WORDS = new Set([
  "rice", "curry", "biryani", "noodle", "roll", "pizza", "margherita", "burger", "pasta", "sandwich", "wrap",
  "dosa", "idli", "vada", "tikka", "salad", "soup", "momo", "kebab", "thali", "chaat", "puri", "paratha",
  "naan", "roti", "khichdi", "cake", "brownie", "kulfi", "halwa", "jamun", "manchurian", "chowmein",
  "shawarma", "taco", "sushi", "korma", "pulao", "upma", "bhaji", "bhature", "custard", "samosa", "pakora",
  "chikki", "fry", "bowl", "sambar", "makhani", "josh", "chicken", "paneer", "masala", "dabeli", "pav",
]);

/** Food words that are not in any Twiggy dish name but often appear in invented ones. */
const EXTRA_FOOD_WORDS = ["cheesy", "cheese", "garlic", "tandoori", "mushroom", "corn", "pepperoni", "mutton", "fish", "prawn", "egg", "veg", "fried", "butter"];

/** Catalogue words that say nothing about the dish itself. */
const NOT_FOOD = new Set(["regular", "large", "combo", "special", "coastal", "and", "of"]);

/** Phrase boundaries besides punctuation. */
const BREAKS = new Set(["and", "or", "with", "from", "like", "plus", "but", "then", "also", "instead"]);

/** Folds plurals only for dish words ("curries" -> "curry", "dosas" -> "dosa"). */
function fold(word: string): string {
  if (DISH_WORDS.has(word)) return word;
  for (const s of [word.endsWith("ies") ? `${word.slice(0, -3)}y` : "", word.slice(0, -2), word.slice(0, -1)])
    if (s && DISH_WORDS.has(s)) return s;
  return word;
}

const segmentsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[*_`#]/g, " ")
    .split(/[^a-z\s]+/) // punctuation and digits end a phrase
    .map((seg) => seg.split(/\s+/).filter(Boolean).map(fold));

/**
 * Returns the dish phrases in `reply` that don't appear in any of `dishNames`
 * (e.g. ["chicken fried rice"]). An empty array means the reply is grounded.
 */
export function findUngroundedDishes(reply: string, dishNames: string[]): string[] {
  const catalogue = dishNames.map((n) => ` ${segmentsOf(n).flat().join(" ")} `);
  const foodWords = new Set([...catalogue.flatMap((n) => n.trim().split(" ")), ...EXTRA_FOOD_WORDS, ...DISH_WORDS]);
  for (const w of NOT_FOOD) foodWords.delete(w);
  const known = (phrase: string) => catalogue.some((name) => name.includes(` ${phrase} `));

  const invented = new Set<string>();
  for (const words of segmentsOf(reply)) {
    let run: string[] = [];
    const flush = () => {
      if (run.some((w) => DISH_WORDS.has(w)) && !known(run.join(" "))) invented.add(run.join(" "));
      run = [];
    };
    for (const w of words) {
      if (foodWords.has(w) && !BREAKS.has(w)) run.push(w);
      else flush();
    }
    flush();
  }
  return [...invented];
}
