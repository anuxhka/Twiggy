// Genie's code gates, end to end: real runGenieTurn, real MCP server, in-memory
// Postgres, and a scripted fake LLM (no network, no quota). Each case is a bug
// found by adversarial testing on 22 Dec, kept here so it cannot come back.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Step = (messages: unknown[]) => { text?: string; calls?: { name: string; args?: Record<string, unknown> }[]; finishReason?: string };
const script: Step[] = [];
const forced: (string | undefined)[] = []; // the tool each call was made to use, if any

vi.mock("../server/agent/llm.js", () => ({
  streamStep: async (messages: unknown[], _tools: unknown, onText: (d: string) => void, mustCall?: string) => {
    forced.push(mustCall);
    const step = script.shift();
    if (!step) throw new Error("fake LLM: script exhausted");
    const r = step(messages);
    if (r.text) onText(r.text);
    const toolCalls = (r.calls ?? []).map((c, i) => ({ id: `c${Date.now()}_${i}`, name: c.name, arguments: JSON.stringify(c.args ?? {}) }));
    return { text: r.text ?? "", toolCalls, usage: { input: 0, output: 0 }, finishReason: r.finishReason ?? (toolCalls.length ? "tool_calls" : "stop") };
  },
  costUsd: () => 0,
  llmConfigured: () => true,
  LlmQuotaError: class extends Error {},
}));
vi.mock("../server/domain/weather.js", () => ({ currentWeather: async () => null }));

import type { Db } from "../server/db/client.js";
import type { UserProfile } from "../server/domain/profile.js";
import { amountQuestion, runGenieTurn, type GenieEvent } from "../server/agent/genie.js";
import { isAffirmative, isNegative, parsePriceCap } from "../server/agent/intent.js";
import { testDb, testUser } from "./helpers.js";

let db: Db;
beforeAll(async () => {
  db = await testDb();
});

let user: UserProfile;
let sessionId: string | undefined;
let lastPreviewId: string | undefined;
let events: GenieEvent[];
beforeEach(async () => {
  script.length = 0;
  forced.length = 0;
  signal = undefined;
  seen = undefined;
  sessionId = undefined;
  lastPreviewId = undefined;
  user = await testUser(db, { diet: "nonveg", city: "Bengaluru", budget: 5000 });
});

let signal: AbortSignal | undefined; // set by a test to play a browser that goes away
let seen: string | null | undefined; // what the browser says it last displayed (undefined: it doesn't say)
async function turn(text: string, ...steps: Step[]) {
  script.push(...steps);
  events = [];
  await runGenieTurn({
    db, user, sessionId, text, signal, seenPreviewId: seen,
    emit: (e) => {
      events.push(e);
      if (e.type === "session") sessionId = e.id;
      if (e.type === "preview") lastPreviewId = (e.preview as { confirmation_id: string }).confirmation_id;
    },
  });
  expect(script.length, "fake LLM script not fully consumed").toBe(0);
}
const placed = () => events.filter((e) => e.type === "order");
const previews = () => events.filter((e) => e.type === "preview");
const finalText = () => events.reduce((acc, e) => (e.type === "text_reset" ? "" : e.type === "text" ? acc + e.delta : acc), "");
const say = (text: string): Step => () => ({ text });
const addAndPreview = (quantity = 1): Step => () => ({ calls: [{ name: "add_to_cart", args: { dish_id: "D0001", quantity } }, { name: "preview_order" }] }); // ₹343 each
const placeLast: Step = () => ({ calls: [{ name: "place_order", args: { confirmation_id: lastPreviewId } }] });

describe("the happy path still works", () => {
  it("preview, then a plain yes in the next message, places the order", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    await turn("yes, go ahead", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });

  it("yes to 'spend more?' raises the limit to that option, and the next yes places it", async () => {
    await turn("a dosa under 300", addAndPreview(), say("Nothing under ₹300; this one is ₹343. Spend more?"));
    expect(previews()).toHaveLength(0); // withheld
    await turn("ok", () => ({ calls: [{ name: "preview_order" }] }), say("₹343. Place it?"));
    expect(previews()).toHaveLength(1);
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });
});

describe("no order without a real yes", () => {
  it.each(["do not place it", "don’t place it", "did you place it?", "ok, what's the total?", "not sure", "yes, with extra cheese", "ok later"])(
    "'%s' does not place the order",
    async (reply) => {
      await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
      await turn(reply, placeLast, say("Placed"));
      expect(placed()).toHaveLength(0);
    },
  );

  it("above ₹2,000, two questions starting with 'ok' are not two confirmations", async () => {
    await turn("seven dosas", addAndPreview(7), say("₹2401 total. Place it?"));
    await turn("ok, is it spicy?", say("Mildly."));
    await turn("ok, how long will it take?", placeLast, say("Placed"));
    expect(placed()).toHaveLength(0);
  });
});

describe("the price limit holds until the user raises it", () => {
  it("a limit stated after a preview blocks placing that preview", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    await turn("hmm, keep it under 300", say("Let me look for something cheaper."));
    await turn("ok", placeLast, say("Done"));
    expect(placed()).toHaveLength(0);
  });

  it("'no' to 'spend more?' keeps the limit, so a later 'ok' does not lift it", async () => {
    await turn("a dosa under 300", addAndPreview(), say("Nothing under ₹300. Spend more?"));
    await turn("no thanks, find something cheaper", say("Looking..."));
    await turn("ok show me the menu", () => ({ calls: [{ name: "preview_order" }] }), say("₹343. Place it?"));
    expect(previews()).toHaveLength(0);
    await turn("yes", placeLast, say("Placed"));
    expect(placed()).toHaveLength(0);
  });
});

describe("reply checks", () => {
  it("a grounding rewrite that still invents a dish is replaced, not shown", async () => {
    await turn("suggest something", say("Try our chicken fried rice!"), say("Try our chicken fried rice, it's great!"));
    expect(finalText().toLowerCase()).not.toContain("chicken fried rice");
  });

  it("a reply cut off twice is retried a third time", async () => {
    await turn("hi", () => ({ text: "Hello! I can he", finishReason: "length" }), () => ({ text: "Hello! I ca", finishReason: "length" }), say("Hello! I can help."));
    expect(finalText()).toBe("Hello! I can help.");
  });
});

describe("yes / no detection (intent.ts)", () => {
  it.each([
    "do not place it", "never place it", "not sure", "i'm not sure", "not okay", "don’t place it",
    "are you sure?", "yes?", "is it done?", "ok what is the delivery time",
    "yes, with extra cheese", "yes and a coke", "yes, two of them", "yes, 2", "ok, extra spicy please", "yes, deliver it to my office",
    "ok later", "place it tomorrow", "haan, baad mein", "ha ha that's funny",
    "ok forget it", "fine leave it", "ok nvm", "fine i'll order somewhere else", "ok cancel that", "yes 2", "sure why not ask my wife",
    // Questions typed without a question mark.
    "ok is that right", "ok is that the total", "ok so is it done", "sure does it include delivery", "yes is this the final amount",
    "ok will it be hot", "fine can you check", "ok that is the total right", "yes the total is 343 right", "ok are you sure",
  ])("'%s' is not a yes", (text) => {
    expect(isAffirmative(text)).toBe(false);
  });

  it.each(["yes", "YES!!!", "Yes, go ahead.", "y", "ok", "haan ji", "theek hai", "kar do", "haanji kar do", "yes please place it", "please place it", "👍 yes",
    "Yes, go ahead and place it.", "yes that's right", "ok just do it", "yes it is", "sure, go for it", "ok cool, place the order", "yes that is correct"])(
    "'%s' is a yes",
    (text) => {
      expect(isAffirmative(text)).toBe(true);
    },
  );

  it("a number is fine only when it is the total being confirmed", () => {
    expect(isAffirmative("yes, confirm ₹2,401", 2401)).toBe(true);
    expect(isAffirmative("yes 2401 is right", 2401)).toBe(true);
    expect(isAffirmative("yes, confirm ₹2,401", 2000)).toBe(false);
    expect(isAffirmative("yes, confirm ₹2,401")).toBe(false);
  });

  it.each(["do not place it", "don’t place it", "not now", "never mind", "rehne do", "abhi nahi", "no thanks", "ok forget it", "fine, leave it", "nvm", "I'll order somewhere else"])("'%s' is a no", (text) => {
    expect(isNegative(text)).toBe(true);
  });
});

describe("price limits (parsePriceCap)", () => {
  it.each([
    ["under ₹1.5k", 1500], ["under 2k please", 2000], ["less than 2 hundred", 200], ["between 100 and 200", 200], ["150-200 range", 200],
    ["my budget is around 300", 300], ["budget: 300", 300], ["300 budget", 300], ["at most 300", 300], ["cheaper than 250", 250],
    ["not over 400", 400], ["max: 300", 300], ["<300", 300], ["under rupees 300", 300], ["200 rupaye tak", 200], ["200 ke neeche", 200],
    ["under 1,500", 1500], ["300 ke andar", 300], ["500 tak, delivery within 30 min", 500], ["for upto 10 people, under 1500", 1500],
    ["my budget is 5000 but keep this one under 300", 300], ["something under ₹40", 40], ["biryani under 250 delivered within 60", 250],
    ["deliver a dosa under 300", 300], ["home delivery under 200", 200], ["is anything here under 150", 150], ["something that arrives in 30 min under 250", 250],
    ["get it here for under 150", 150], ["a snack under 100", 100], ["biryani in under 300", 300], ["under 30", 30],
  ])("'%s' -> %d", (text, cap) => {
    expect(parsePriceCap(text)).toBe(cap);
  });

  it.each(["delivery within 30 minutes", "upto 10 people", "chicken 65, max spice", "up to 20% off", "under 45 min please", "no less than 300 please", "not under 300", "under 5 mins", "can you get it here in under 30", "delivery within 60", "arrive within 45", "any dosa within 5 km", "within 30", "deliver in under 60", "5 km away"])(
    "'%s' is not a price limit",
    (text) => {
      expect(parsePriceCap(text)).toBeNull();
    },
  );
});

describe("sessions survive failures (round 2)", () => {
  it("a turn that fails after showing a preview keeps the session, so the next yes still places", async () => {
    const boom: Step = () => {
      throw new Error("provider 500");
    };
    await expect(turn("a mysore masala dosa", addAndPreview(), boom)).rejects.toThrow("provider 500");
    expect(previews()).toHaveLength(1);
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });

  it("an empty reply is retried, and the session keeps working afterwards", async () => {
    await turn("hi", say(""), say("Hello! What would you like?"));
    expect(finalText()).toBe("Hello! What would you like?");
    await turn("thanks", say("You're welcome."));
    expect(finalText()).toBe("You're welcome.");
  });

  it("running out of tool steps still ends with a reply", async () => {
    const search: Step = () => ({ calls: [{ name: "search_restaurants", args: { query: "dosa" } }] });
    await turn("find me something", ...Array.from({ length: 8 }, () => search));
    expect(finalText()).toMatch(/couldn't finish/);
  });

  it("two turns on one session run one after the other, and both are kept", async () => {
    await turn("first", say("One."));
    const sid = sessionId!;
    script.push(say("Two."), say("Three."));
    await Promise.all([
      runGenieTurn({ db, user, sessionId: sid, text: "second", emit: () => {} }),
      runGenieTurn({ db, user, sessionId: sid, text: "third", emit: () => {} }),
    ]);
    const { rows } = await db.query<{ messages: { role: string; content: string }[] }>("SELECT messages FROM chat_sessions WHERE id = $1", [sid]);
    expect(rows[0]!.messages.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["first", "second", "third"]);
  });
});

describe("a changed cart is always followed by a preview", () => {
  const add = (quantity = 1): Step => () => ({ calls: [{ name: "add_to_cart", args: { dish_id: "D0001", quantity } }] });
  const preview: Step = () => ({ calls: [{ name: "preview_order" }] });

  it("answering straight after adding is dropped, the preview is made compulsory, and a yes then works", async () => {
    await turn("a mysore masala dosa", add(), say("Added! Anything else?"), preview, say("₹343 total. Place it?"));
    expect(forced).toEqual([undefined, undefined, "preview_order", undefined]);
    expect(previews()).toHaveLength(1);
    expect(finalText()).toBe("₹343 total. Place it?");
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });
  it("isn't forced when the model previews by itself, or nothing changed", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    await turn("what's in my cart?", () => ({ calls: [{ name: "view_cart" }] }), say("One dosa."));
    expect(forced.every((f) => f === undefined)).toBe(true);
  });
  it("isn't forced on an emptied cart or a refused add", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    await turn("remove it", () => ({ calls: [{ name: "update_cart_item", args: { dish_id: "D0001", quantity: 0 } }] }), say("Your cart is empty."));
    await turn("add D9999", () => ({ calls: [{ name: "add_to_cart", args: { dish_id: "D9999" } }] }), say("I couldn't find that."));
    expect(forced.every((f) => f === undefined)).toBe(true);
  });
  it("still respects the user's price limit", async () => {
    await turn("a dosa under 300", add(), say("Added!"), preview, say("Nothing fits under ₹300. Spend ₹343?"));
    expect(previews()).toHaveLength(0);
  });
  it("tells the model which cart the user had when they wrote", async () => {
    const seen: string[] = [];
    const note = (step: Step): Step => (messages) => { seen.push((messages[0] as { content: string }).content); return step(messages); };
    await turn("a mysore masala dosa", note(add()), note(preview), note(say("₹343 total. Place it?")));
    for (const prompt of seen) expect(prompt).toContain("Cart before this message: empty");
    await turn("make it two", note(() => ({ calls: [{ name: "update_cart_item", args: { dish_id: "D0001", quantity: 2 } }, { name: "preview_order" }] })), say("₹686. Place it?"));
    expect(seen.at(-1)).toMatch(/Cart before this message: .*1 x Mysore Masala Dosa/);
  });
});

// Found by the senior review (24 Dec): a "yes" could confirm something the user never saw.
describe("a yes only confirms what reached the user", () => {
  const refusedBy = () => events.filter((e) => e.type === "tool_result" && e.name === "place_order" && !e.ok).map((e) => (e as { summary: string }).summary);
  const leaving = () => {
    const gone = new AbortController();
    signal = gone.signal;
    return gone;
  };

  it("a preview made after the browser went away is not confirmed by the next yes", async () => {
    const gone = leaving();
    await turn("a mysore masala dosa", () => { gone.abort(); return addAndPreview()([]); });
    signal = undefined;
    await turn("yes", placeLast, say("Let me show you the order first."));
    expect(placed()).toHaveLength(0);
    expect(refusedBy()[0]).toMatch(/No order preview has been shown/);
  });

  it("nor is one whose turn the browser left before it ended", async () => {
    const gone = leaving();
    await turn("a mysore masala dosa", addAndPreview(), () => { gone.abort(); return { text: "₹343 total. Place it?" }; });
    expect(previews()).toHaveLength(1); // it was sent, but nobody may have been there
    signal = undefined;
    await turn("yes", placeLast, say("Let me show you the order first."));
    expect(placed()).toHaveLength(0);
    expect(refusedBy()[0]).toMatch(/No order preview has been shown/);
  });

  it("nor one the browser says it never displayed", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    seen = null; // the page shows no preview
    await turn("yes", placeLast, say("Let me show you the order first."));
    expect(placed()).toHaveLength(0);
    await turn("show it", () => ({ calls: [{ name: "preview_order" }] }), say("₹343 total. Place it?"));
    seen = lastPreviewId!;
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });

  it("a yes that doesn't directly follow the preview is not a yes to it", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    await turn("how long will it take", say("About 38 minutes. Want something faster instead?"));
    await turn("yes", placeLast, say("Here is the order again."));
    expect(placed()).toHaveLength(0);
    expect(refusedBy()[0]).toMatch(/doesn't directly follow/);
  });

  it("a yes whose reply failed can simply be said again", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    await expect(turn("yes", () => { throw new Error("provider 500"); })).rejects.toThrow("provider 500");
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });

  it("'ok forget it' withdraws the preview instead of confirming it", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    await turn("ok forget it", placeLast, say("No problem, I've dropped it."));
    expect(placed()).toHaveLength(0);
    await turn("yes", placeLast, say("There's nothing to place."));
    expect(placed()).toHaveLength(0);
    expect(refusedBy()[0]).toMatch(/No order preview has been shown/);
  });
});

describe("above ₹2,000 the code asks for the amount itself", () => {
  const reply = () => finalText();

  it("the first yes gets the fixed question with no model call; the next yes places it", async () => {
    await turn("7 mysore masala dosas", addAndPreview(7), say("₹2,401 total. Place it?"));
    await turn("yes"); // nothing scripted: the model must not be called
    expect(reply()).toBe(amountQuestion(2401));
    expect(reply()).toContain("₹2,401");
    expect(placed()).toHaveLength(0);
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
    expect((placed()[0] as { order: { total: number } }).order.total).toBe(2401);
  });

  it("'yes, confirm ₹2,401' answers it; a different amount does not", async () => {
    await turn("7 mysore masala dosas", addAndPreview(7), say("₹2,401 total. Place it?"));
    await turn("yes");
    await turn("yes, confirm ₹2,000", placeLast, say("That isn't the total. It's ₹2,401."));
    expect(placed()).toHaveLength(0);
    await turn("show me again", () => ({ calls: [{ name: "preview_order" }] }), say("₹2,401 total. Place it?"));
    await turn("yes");
    await turn("yes, confirm ₹2,401", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });

  it("a question sent after the browser left doesn't count, so it is asked again", async () => {
    await turn("7 mysore masala dosas", addAndPreview(7), say("₹2,401 total. Place it?"));
    const gone = new AbortController();
    gone.abort();
    signal = gone.signal;
    await turn("yes");
    signal = undefined;
    await turn("yes"); // asked again, still no model call
    expect(reply()).toBe(amountQuestion(2401));
    expect(placed()).toHaveLength(0);
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });

  it("a yes to 'spend more?' raises the limit to the cheapest option that was held back", async () => {
    const setAndPreview = (quantity: number): Step => () => ({ calls: [{ name: quantity === 1 ? "add_to_cart" : "update_cart_item", args: { dish_id: "D0001", quantity } }, { name: "preview_order" }] });
    await turn("a dosa under 300", setAndPreview(1), setAndPreview(5), say("Nothing fits under ₹300. One dosa is ₹343. Spend more?"));
    expect(previews()).toHaveLength(0);
    await turn("yes", () => ({ calls: [{ name: "preview_order" }] }), say("Five dosas are ₹1,715, above your limit."));
    expect(previews()).toHaveLength(0); // the limit went to ₹343, not ₹1,715
  });
});

// Senior review, third visit: a cheaper preview shown after a dearer one was held back.
describe("a held-back option doesn't leak into the next yes", () => {
  const setAndPreview = (quantity: number, first = false): Step => () => ({ calls: [{ name: first ? "add_to_cart" : "update_cart_item", args: { dish_id: "D0001", quantity } }, { name: "preview_order" }] });

  it("yes to the cheaper preview places it and leaves the limit where it was", async () => {
    await turn("two dosas under 400", setAndPreview(2, true), setAndPreview(1), say("Two come to ₹686, over your limit. One is ₹343. Place it?"));
    expect(previews()).toHaveLength(1); // ₹686 held back, ₹343 shown
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
    expect((placed()[0] as { order: { total: number } }).order.total).toBe(343);
    await turn("another two of those", setAndPreview(2, true), say("That would be ₹686, above your ₹400 limit. Spend more?"));
    expect(previews()).toHaveLength(0); // the limit is still ₹400
  });

  it("above ₹2,000 it still takes exactly two yeses", async () => {
    await turn("seven dosas under 2100", setAndPreview(7, true), setAndPreview(6), say("Seven are over your limit. Six come to ₹2,058. Place it?"));
    expect(previews()).toHaveLength(1);
    await turn("yes"); // the amount question, from the code
    expect(finalText()).toBe(amountQuestion(2058));
    await turn("yes", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });
});

// Fourth review (24 Dec): the reader now understands whole phrases instead of checking word lists.
describe("yes / no: only what is fully understood counts", () => {
  it.each([
    "sure thing", "okk", "yesss", "sounds great", "looks good, place it", "that's right", "absolutely", "great, go ahead", "book it", "let's do it", "works for me",
    "just place it", "i confirm", "👍", "please do", "all good, go ahead", "yes I'm sure", "sure why not", "no problem, go ahead", "order now", "checkout", "i'll take it", "good to go",
    "thanks, go ahead", "kardo", "order kar do", "sahi hai", "chalega", "haan bhej do", "mangwa do", "pakka", "hanji", "haan kr do", "kardo bhai", "ok 👍",
    "हाँ", "हां कर दो", "ठीक है", "जी हाँ",
  ])("'%s' is a yes, and never a no", (text) => {
    expect([isAffirmative(text), isNegative(text)]).toEqual([true, false]);
  });
  it.each([
    "ok नहीं चाहिए", "ok रुको", "ok लेकिन दो कर दो", "yes २ कर दो", "yes पर एक और", "ok வேண்டாம்", "ok 再来一个", "ok ещё один", // other scripts used to be deleted before reading
    "ok 👎", "yes ❌", "ok 🚫", "yes ½", "ok and", "yes and then", "ok so", "ok just", "ok that's the order right", "ok you sure", "haan do kar do", "haan do", "ok do kar do",
    "ok send me the order", "ok thanks for the order", "ok do you", "ok for now", "thanks", "hmm", "bhai", "", "   ", "ok ok but", "right?",
  ])("'%s' is not a yes", (text) => {
    expect(isAffirmative(text)).toBe(false);
  });
  it.each(["ok नहीं चाहिए", "रुको", "मत करो", "रहने दो", "ok 👎", "ok ❌", "nooo", "hata do", "band karo"])("'%s' is a no", (text) => {
    expect(isNegative(text)).toBe(true);
  });
  it("in Hindi script: 'ok नहीं चाहिए' drops the preview, 'हाँ' places it", async () => {
    await turn("a mysore masala dosa", addAndPreview(), say("₹343 total. Place it?"));
    await turn("ok नहीं चाहिए", placeLast, say("No problem."));
    expect(placed()).toHaveLength(0);
    await turn("a mysore masala dosa", () => ({ calls: [{ name: "preview_order" }] }), say("₹343 total. Place it?"));
    await turn("हाँ, कर दो", placeLast, say("Placed!"));
    expect(placed()).toHaveLength(1);
  });
});

describe("price limits: a number that could buy a dish is a price", () => {
  it.each([
    ["within 100", 100], ["a dessert within 100", 100], ["home delivery under 100", 100], ["anything here under 100", 100], ["something that comes under 120", 120],
    ["budget - 300", 300], ["budget = 300", 300], ["150 se neeche", 150], ["150 se zyada nahi", 150], ["zyada se zyada 200", 200], ["300 mein kuch", 300],
  ])("'%s' -> %d", (text, cap) => {
    expect(parsePriceCap(text)).toBe(cap);
  });
  it.each([
    "biryani for 10-12 of us", "deliver between 19:00 and 20:00", "between 12:30 and 13:30", "free from 10 to 12", "flat 4-12, MG road", "call 98765-43210",
    "something healthy under 500 calories", "less than 400 kcal", "under 30m", "deliver in 20 to 30", "items 3 and 15", "within 90",
  ])("'%s' is not a price limit", (text) => {
    expect(parsePriceCap(text)).toBeNull();
  });
});
