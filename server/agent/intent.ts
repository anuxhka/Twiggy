// Did the user just say yes or no? Deterministic, so the order gate in
// genie.ts never depends on the LLM's opinion of what the user meant.
//
// How a yes is recognised: the WHOLE message must be made of phrases that mean yes
// ("yes", "go ahead", "kar do"), padding ("please", "bhai") and joining words between two
// yes phrases ("go ahead AND place it"). One word that doesn't fit makes it not a yes.
// Earlier versions accepted a message that started with a yes and contained nothing on a
// list of bad words; every list missed something ("ok forget it", "ok is that right",
// "ok नहीं चाहिए"). Here anything unknown, in any script, is simply not a yes.
//
// The bias is deliberate: a false yes places an order they did not agree to, while a missed
// yes costs one more "yes" (genie.ts shows the order again and asks plainly).
import { MAX_QUANTITY_PER_ITEM } from "../domain/cart.js";

/** Phrases that mean yes anywhere in the message. Longest match first. */
const YES = `
yes|y|yeah|yep|yup|ya|yea|sure|sure thing|ok|okay|k|alright|all right|fine|perfect|done|agreed|deal|affirmative
confirm|confirmed|confirm it|confirm that|confirm this|confirm the order|confirm the total|confirm order|i confirm|i agree|yes it is
go ahead|please go ahead|go for it|go on|continue|proceed|carry on|do it|just do it|please do|let's do it|let's go|let's go ahead|that will do|that'll do
place it|place that|place this|place it for me|place the order for me|order it for me|deliver it|go ahead then|place it then|do it then|order it then|place the order|place this order|place that order|place order|place my order|place it now|order it|order that|order this|order now|order it now|do it now
book it|send it|buy it|get it|checkout|check out|submit|submit it|pay|finalize it|finalise it|finalize|finalise|lock it in|make the order|go ahead with it|go ahead with the order|go ahead with that
sounds good|sounds great|sounds perfect|looks good|looks great|looks right|looks perfect|looks fine|looks ok|looks okay|works for me|that works|that's fine|that is fine|it's fine|this is fine|all good|good to go|all set
that's right|that is right|that's correct|that is correct|it's correct|it is correct|it's right|that's it|that's perfect
i want it|i'll take it|i will take it|i'm sure|i am sure|no problem|why not|sure why not|absolutely|definitely|of course|ofc|certainly|obviously|indeed|exactly
haan|han|ha|haa|haanji|hanji|ji|ji haan|haan ji|theek hai|thik hai|theek h|thik h|theek|thik|sahi hai|bilkul|zaroor|zarur|pakka|chalo|chalega|ho jaye|ho jaaye
kar do|kardo|kar dijiye|kar dena|kar de|karo|kar do na|kar hi do|order kar do|order kardo|order karo|order kar dijiye|place kar do|final kar do|confirm kar do|book kar do|abhi kar do|jaldi kar do
bhej do|manga do|mangwa do|le lo|de do|yahi chahiye|yehi chahiye|yahi kar do|yahi order kar do|yehi order kar do
हाँ|हां|हा|जी|जी हाँ|जी हां|हाँ जी|हां जी|ठीक है|ठीक|कर दो|कर दीजिए|कर दीजिये|ऑर्डर कर दो|ऑर्डर करो|चलो|बिल्कुल|पक्का|मंगवा दो|भेज दो
`;
/** Mean yes only as the first thing said: "right" also ends a question ("ok that's the order right"). */
const YES_AT_START = "right|correct|great|good|cool|nice|ready|good idea";
/** Padding that may stand anywhere and means nothing by itself. */
const PADDING = `please|pls|plz|kindly|thanks|thank you|thank u|thx|bhai|yaar|sir|boss|genie|hmm|hm|oh|ah|uh|great|good|nice|cool|awesome|actually|definitely|absolutely|na|g|कृपया|भाई|जी`;
/** Join two yes phrases, or lead into one; never the last word ("ok and", "ok so", "ok just"). */
const JOINING = "and|so|then|just|now|toh|to|phir|aur";

const words = (list: string) => list.split(/[|\n]/).map((p) => p.trim()).filter(Boolean);
const phraseSet = (list: string) => new Set(words(list));
const YES_PHRASES = phraseSet(YES), START_PHRASES = phraseSet(YES_AT_START), PADDING_PHRASES = phraseSet(PADDING), JOINERS = phraseSet(JOINING);
const LONGEST_PHRASE = Math.max(...[...YES_PHRASES, ...PADDING_PHRASES].map((p) => p.split(" ").length));

/** Emoji that agree, or are only friendly. Any other emoji or symbol is not part of a yes. */
const GOOD_EMOJI = /[\u{1F44D}\u{1F44C}\u{1F64F}\u{2705}\u{2714}\u{1F642}\u{1F60A}\u{1F600}-\u{1F604}\u{1F60B}\u{1F60D}\u{1F929}\u{1F389}\u{2764}\u{1F9E1}\u{1F44F}\u{1F4AF}\u{1F91D}\u{1F924}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu;
const THUMBS_UP = /[\u{1F44D}\u{1F44C}\u{2705}\u{2714}]/u;

/** "yesss" -> "yes", "okkk" -> "ok", "haaan" -> "haan": people stretch these words. */
function unstretch(word: string): string {
  return word.replace(/^ye+s+$/, "yes").replace(/^o+k+(?:a+y+|ie|ey)?$/, (w) => (/y|e/.test(w) ? "okay" : "ok")).replace(/^k{2,}$/, "ok")
    .replace(/^ye+a+h*$/, "yeah").replace(/^y[eu]+p+$/, "yep").replace(/^ha{2,}n+$/, "haan").replace(/^(?:hn|hnji|haanjee)$/, (w) => (w === "hn" ? "haan" : "haanji"))
    .replace(/^kr$/, "kar").replace(/^krdo$/, "kardo").replace(/^tik$/, "theek").replace(/^lets$/, "let's").replace(/^thats$/, "that's").replace(/^its$/, "it's").replace(/^im$/, "i'm");
}

/** Lower case, straight apostrophes, punctuation as spaces. Letters and marks of every script are kept. */
const plain = (text: string) => text.normalize("NFC").toLowerCase().replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[.,!;:"()*_~\-\u2013\u2014\u0964]+/g, " ");

/**
 * True for a message that is nothing but a yes ("yes", "Yes, go ahead and place it.",
 * "haan kar do"). `total` is the amount being confirmed: repeating exactly that amount is
 * fine ("yes, ₹2,401"); any other number is a quantity, a time or an edit.
 */
export function isAffirmative(text: string, total?: number): boolean {
  if (/\?/.test(text)) return false; // a question
  // The amount: "₹2,401", "rs 2401", "2401 rupees", "2401/-", with "for" before or "is fine" after.
  let amountOk = true;
  let t = text.replace(/(\d),(?=\d)/g, "$1").replace(/(?:\bfor\s+|\bof\s+)?(?:₹|\brs\.?|\binr)?\s*(\d+(?:\.\d+)?)\s*(?:\/-|(?:rs|inr|rupees?)\b)?(?:\s*(?:only|is (?:fine|ok|okay|right|correct|good)))?/gi, (_m, n: string) => {
    if (total == null || Number(n) !== total) amountOk = false;
    return " ";
  });
  if (!amountOk) return false;
  const thumbsUp = THUMBS_UP.test(t);
  t = plain(t).replace(GOOD_EMOJI, " ");
  const tokens = t.split(/\s+/).filter(Boolean).map(unstretch);
  if (tokens.length > 12) return false;
  if (tokens.length === 0) return thumbsUp; // "👍" on its own
  // Read the message left to right as known phrases, the longest first.
  let saidYes = thumbsUp, joining = false;
  for (let i = 0; i < tokens.length; ) {
    let matched = 0;
    for (let n = Math.min(LONGEST_PHRASE, tokens.length - i); n > 0 && !matched; n--) {
      const phrase = tokens.slice(i, i + n).join(" ");
      if (YES_PHRASES.has(phrase) || (i === 0 && n === tokens.length && START_PHRASES.has(phrase))) { saidYes = true; joining = false; matched = n; }
      else if (PADDING_PHRASES.has(phrase)) matched = n;
      else if (JOINERS.has(phrase)) { joining = true; matched = n; }
    }
    if (!matched) return false; // something this reader doesn't know: not a plain yes
    i += matched;
  }
  return saidYes && !joining;
}

const NO = [
  "no", "n", "nope", "nah", "cancel", "stop", "don't", "dont", "do not", "not", "never", "wait", "hold on",
  "nahi", "nahin", "nai", "mat", "ruko", "rukiye", "rehne do", "rehne de", "band karo", "hatao", "hata do",
  // Backing out without the word "no": "ok forget it", "fine, leave it", "nvm".
  "forget it", "forget", "leave it", "nvm", "nevermind", "drop it", "skip it", "scrap it", "changed my mind", "abort", "start over",
  "somewhere else", "elsewhere", "no need", "some other time", "maybe later", "chhodo", "chodo", "chhod do", "jaane do", "jane do",
  "नहीं", "नही", "नहि", "मत", "रुको", "रुकिए", "रुकिये", "रहने दो", "छोड़ो", "बाद में", "कैंसल", "कैंसिल",
];
const BAD_EMOJI = /[\u{1F44E}\u{274C}\u{1F6AB}\u{26D4}\u{1F645}\u{270B}\u{1F6D1}]/u;

/** The user is turning it down or backing out. A message that is a plain yes ("why not", "no problem, go ahead") never is. */
export function isNegative(text: string): boolean {
  if (BAD_EMOJI.test(text)) return true;
  if (isAffirmative(text)) return false;
  const t = ` ${plain(text).replace(/[^\p{L}\p{M}\s']/gu, " ").replace(/\s+/g, " ").trim().replace(/\bno{2,}\b/g, "no")} `;
  return NO.some((n) => t.includes(` ${n} `));
}

// Hindi words in Roman letters that are neither English words nor part of a dish or
// restaurant name (tests/units.test.ts checks the names). "do", "main", "me", "to" and "hi"
// are left out because they are English words too.
const HINDI_WORDS = new Set(words(`
hai|hain|hoon|kya|kyu|kyun|kaise|kaisa|kitna|kitne|kitni|kab|kahan|kaun|kaunsa|konsa|kuch|kuchh|koi|nahi|nahin|nhi|mat|chahiye|chaiye|chahie
karo|karna|karke|kar|kardo|dikhao|dikha|batao|bata|bolo|lao|laao|mangwa|mangwao|mangao|bhejo|bhej|hatao|hata|dedo|dena|dijiye|rehne|ruko|rukiye|chhodo|chodo
mera|meri|mere|mujhe|hume|humko|hamara|aap|aapka|tum|yeh|woh|wala|wali|wale|aur|bhi|toh|phir|abhi|jaldi|thoda|thodi|zyada|jyada|accha|acha|achha
theek|haan|haanji|hanji|bilkul|pakka|chalega|chalo|sahi|andar|neeche|niche|upar|mein|ka|ki|ke|ko|ek|bina|khana|bhookh|pasand|meetha|teekha`));

/** The message is in Hinglish or Hindi, so the reply to it should be in Hinglish. Only this message counts, not the ones before it. */
export function isHinglish(text: string): boolean {
  return /\p{Script=Devanagari}/u.test(text) || plain(text).split(/[^\p{L}\p{M}']+/u).some((w) => HINDI_WORDS.has(unstretch(w)));
}

// A number followed by one of these is a time, a headcount or a discount, not a price.
const NOT_MONEY_UNIT = /^\s*(?:m|min|mins|minute|minutes|hr|hrs|hour|hours|people|persons?|log|guests?|of us|%|percent|km|kms|pcs|pieces|items?|plates?|cal|cals|calories|kcal|g|gm|gms|grams?|kg|ml)\b|^\s*%|^\s*:\d/;
const NUM = String.raw`(\d+(?:\.\d+)?)\s*(k\b|hundred\b)?`; // "5 km" is not 5k
const CURRENCY = String.raw`(?:rs\.?|inr|₹|rupees?|rupaye|rupay)?`;

const MONEY_WORD = /rs\.?|inr|₹|rupees?|rupaye|rupay/;
const MONEY_WORD_NEXT = /^\s*(?:rs\.?|inr|₹|rupees?|rupaye|rupay|bucks)\b/;
/** The cheapest dish on Twiggy, so a smaller bare number can be a wait; a larger one is a price. */
const CHEAPEST_DISH = 92;
// Words that make a small number a delivery time when they come straight before "under 30":
// "delivered within 45", "get it here in under 30".
const TIME_BEFORE = /\b(?:(?:deliver\w*|arriv\w*|reach\w*|here|ready|comes?)(?:\s+(?:to me|here|it))?(?:\s+in)?|in)\s*$/;

/** What follows the number is a thing being counted, not the rest of a sentence about money. */
const COUNTS = /^\s*(?!(?:please|pls|plz|for|from|in|at|to|on|near|with|per|total|only|each|max|and|or|but|if|so|is|delivered|today|tonight|now|ok|okay|ke|tak|se|mein|me|hai)\b)[a-z]/;

function toAmount(n: string, suffix?: string) {
  const v = Number(n) * (suffix === "k" ? 1000 : suffix === "hundred" ? 100 : 1);
  return Number.isFinite(v) && v >= 10 && v <= 1_000_000 ? Math.round(v) : null;
}

/**
 * A price limit the user states, e.g. "under 150", "max ₹400", "within 300",
 * "under 1.5k", "between 100 and 200", "300 ke andar", "500 tak". Returns the
 * number, or null if none is stated. Numbers that are times, headcounts or
 * discounts ("within 30 minutes", "for 10 people", "20% off") are ignored, and
 * so are floors ("no less than 300").
 */
export function parsePriceCap(text: string): number | null {
  const t = text.toLowerCase().replace(/(\d),(\d)/g, "$1$2");
  const candidates: { at: number; value: number }[] = [];
  /** `kind`: "limit" is a keyword before the number, which can be a wait; "range", "loose" and "have" need to look like money. */
  const consider = (re: RegExp, numGroup: number, kind: "limit" | "range" | "loose" | "have" | "sure") => {
    for (const m of t.matchAll(re)) {
      const after = t.slice(m.index! + m[0].length);
      if (NOT_MONEY_UNIT.test(after)) continue;
      const value = toAmount(m[numGroup]!, m[numGroup + 1]);
      if (value == null) continue;
      const money = MONEY_WORD.test(m[0]) || MONEY_WORD_NEXT.test(after);
      if (!money) {
        // A limit is a price unless it plainly reads as a wait: too small to buy anything,
        // and "within N" or a delivery word straight before it. Anything unclear stays a
        // price: a limit that is too low only costs a question.
        if (kind === "limit" && value < CHEAPEST_DISH && (/^within\b/.test(m[0]) || TIME_BEFORE.test(t.slice(0, m.index!)))) continue;
        // "max 10 dosas": a number of one dish that can be ordered, straight before a word, counts
        // things. Above that it stays a price ("a snack under 80 yaar"): too low only costs a question.
        if (value <= MAX_QUANTITY_PER_ITEM && COUNTS.test(after)) continue;
        // "i have 500 loyalty points", "i have 300 guests": not money. "i have 300 left" is.
        if (kind === "have" && COUNTS.test(after) && !/^\s*(?:left|cash|remaining|between|altogether|this|today)\b/.test(after)) continue;
        // "10-12 of us", "between 19:00 and 20:00", "98765-43210": two numbers aren't a price range by themselves.
        if ((kind === "range" || kind === "loose" || kind === "have") && (value < CHEAPEST_DISH || value > 10_000)) continue;
      }
      candidates.push({ at: m.index!, value });
    }
  };
  // "between 100 and 200", "150-200": the upper end is the limit.
  consider(new RegExp(String.raw`(?:between\s*)?${CURRENCY}\s*\d+(?:\.\d+)?\s*(?:-|to|and)\s*${CURRENCY}\s*${NUM}(?!\s*(?:k\b|hundred))`, "g"), 1, "range");
  // Keyword before the number: "under 300", "at most ₹300", "budget is around 300", "limit is 300", "<300".
  const AROUND = String.raw`(?:\s*(?:around|about|roughly|approx\.?|only|just))?`;
  const BE = String.raw`(?:\s*(?:of|is|to|at|now|hai|[:=~-]))*`;
  const before = (words: string, kind: "limit" | "have" = "limit") => consider(new RegExp(String.raw`(?<!\bno |\bnot |\bnothing )(?:${words})${AROUND}\s*${CURRENCY}\s*${NUM}`, "g"), 1, kind);
  before(String.raw`\b(?:under|below|less th[ae]n|lesser than|cheaper than|within|at (?:the )?most|up ?to|upto|till|not more than|no more than|zyada se zyada|jyada se jyada)|<`);
  before(String.raw`\bmax(?:imum)?\.?(?: (?:price|amount|spend|total|bill|cost))?${BE}|\b(?:budget|limit|cap)(?:'s)?(?: it| this| that)?(?: for [^.,;!?]{1,25}? (?:is|hai))?${BE}|\bkeep (?:it|this|that|the (?:total|bill|price|order))(?: to| at| around)`);
  // "nothing over 300", "don't spend more than 300", "shouldn't cross 300": a negative, then going over.
  consider(
    new RegExp(String.raw`\b(?:nothing|not|no|never|none|don'?t|do not|doesn'?t|shouldn'?t|can'?t|cannot|won'?t|without|avoid)\b(?!\s+(?:[a-z']+\s+){0,3}?(?:mind|matter|care|big deal|problem|issue|worry|worries|worried|fussed|bothered)\b)[^.,;!?\d]{0,30}\b(?:over|above|more than|beyond|past|exceed(?:s|ing)?|cross(?:es|ing)?|higher than|costlier than)\s*${CURRENCY}\s*${NUM}`, "g"),
    1,
    "limit",
  );
  // "I only have 300", "I can spend 300": what they have to spend.
  before(String.raw`\b(?:i|we)(?:'ve| have)?(?: only)?(?: have| got)(?: only)?|\b(?:can|could|will|only|want to|happy to|i'll|we'll)(?: only)? (?:spend|pay)`, "have");
  // Keyword after the number: "300 ke andar", "200 rupaye tak", "300 max please", "300 or less", "300 budget".
  consider(
    new RegExp(String.raw`${CURRENCY}\s*${NUM}\s*${CURRENCY}\s*(?:ke andar|ke under|ke neeche|ke niche|se neeche|se niche|se (?:zyada|jyada|upar|jada) (?:nahi|nahin|nhi|mat|na)|tak|se kam|(?:or|and) (?:less|under|below|lower|cheaper)(?!\s*(?:rs\.?|inr|₹)?\s*\d)|at (?:the )?most|tops|max(?:imum)?(?!\s+(?:spice|spicy|heat))|(?:ka |hai )?budget|limit)\b`, "g"),
    1,
    "sure",
  );
  // "300 mein kuch", "300 me": something for 300. Only for amounts that could buy a dish.
  consider(new RegExp(String.raw`${CURRENCY}\s*${NUM}\s*${CURRENCY}\s*(?:mein|me|main)\b`, "g"), 1, "loose");
  if (candidates.length === 0) return null;
  // Several numbers ("my budget is 5000 but keep this one under 300"): the lowest is the
  // safe reading. Too low only costs a "spend more?" question; too high spends their money.
  return Math.min(...candidates.map((c) => c.value));
}
