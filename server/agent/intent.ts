// Did the user just say yes or no? Deterministic, so the order gate in
// genie.ts never depends on the LLM's opinion of what the user meant.
// Covers English and common Hinglish ("haan", "kar do", "theek hai").
const YES = [
  "yes", "y", "yeah", "yep", "yup", "ya", "yea", "sure", "ok", "okay", "k", "confirm", "confirmed", "go ahead",
  "place it", "place the order", "place order", "order it", "do it", "proceed", "sounds good", "perfect", "done",
  "haan", "han", "haa", "ha", "haanji", "ji", "ji haan", "theek hai", "thik hai", "kar do", "karo", "chalo", "bilkul",
];
const NO = ["no", "n", "nope", "nah", "cancel", "stop", "don't", "dont", "wait", "hold on", "nahi", "nahin", "mat karo", "ruko"];

function normalize(text: string) {
  return text.toLowerCase().replace(/[^a-z\s']/g, " ").replace(/\s+/g, " ").trim();
}

// "yes but make it two" is an edit, not a confirmation.
const EDIT_WORDS = /\b(but|make|add|change|swap|remove|instead|also|more|less|another|without|replace|aur|lekin|badal)\b/;

/** True for a short message that is clearly a plain yes ("yes", "yes please place it", "haan kar do"). */
export function isAffirmative(text: string): boolean {
  const t = normalize(text);
  if (!t || t.split(" ").length > 8) return false;
  if (isNegative(text) || EDIT_WORDS.test(t)) return false;
  return YES.some((y) => t === y || t.startsWith(`${y} `) || t.endsWith(` ${y}`) || t.includes(` ${y} `));
}

export function isNegative(text: string): boolean {
  const t = normalize(text);
  return NO.some((n) => t === n || t.startsWith(`${n} `) || t.includes(` ${n} `) || t.endsWith(` ${n}`));
}
