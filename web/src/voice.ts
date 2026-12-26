// Voice ordering (bonus): speech in via the browser's Web Speech API,
// speech out via speechSynthesis. No server or API key involved.
import { useCallback, useEffect, useRef, useState } from "react";

type Heard = ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { results: Heard }) => void) | null;
  onend: (() => void) | null; onerror: ((e: { error?: string }) => void) | null;
  start(): void; stop(): void; abort(): void;
};

function createRecognition(): Recognition | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

// Chrome listens for English, so Hinglish comes back as the nearest English words:
// "ek regular pav bhaji" was heard as "Egg regular power bhaji".
const MISHEARD: [RegExp, string][] = [
  [/\b(?:power|pau|pao|paav|bhaav|pow|paw|pub) (?:bhaji|bhajji|baji|bhaaji|budgie|bargy)\b/gi, "pav bhaji"],
  [/\b(?:vada|wada|bada|water|vara) (?:power|pau|pao|paav|pow|paw|pub)\b/gi, "vada pav"],
  [/\b(?:medu|made you|mehndi|meadow|maidu) (?:vada|wada|water|bada|vara)\b/gi, "medu vada"],
  [/\b(?:bell|bail|bhail|belle|bill) (?:puri|poori|pury|purry)\b/gi, "bhel puri"], [/\b(?:funny|honey|penny|paani|pony) (?:puri|poori|pury|purry)\b/gi, "pani puri"],
  [/\b(?:masala|mysore masala) (?:dose|doza|those are|dosage|does a)\b/gi, "masala dosa"], [/\b(?:italy|idly|ideally) (?:sambar|sambhar|samba|somber)\b/gi, "idli sambar"],
  [/\b(?:zeera|gira|zira|jira|jeera) (?:rice|price)\b/gi, "jeera rice"], [/\b(?:doll|dull|dal|daal) (?:makhani|makhni|mccartney|macaroni)\b/gi, "dal makhani"],
  [/\b(?:gulab|gulaab|glob) (?:jamun|jaman|jamoon|german)\b/gi, "gulab jamun"], [/\b(?:rogan|rogen|rohan|logan) (?:josh|joe'?s)\b/gi, "rogan josh"],
  [/\b(?:cholay|chole|choli|chola|surely) (?:bhature|bhatura|batura|bature)\b/gi, "chole bhature"], [/\b(?:pioneer|panner|paner) (?=biryani|butter|tikka|rice)/gi, "paneer "],
  // "ek" (one) is heard as "egg". Before a dish that has no egg version it can only be "ek".
  [/\begg (?=(?:(?:regular|large|special|combo|plate|full|half) )?(?:pav bhaji|vada pav|medu vada|bhel puri|pani puri|masala dosa|mysore|dosa|idli|jeera|dal|paneer|chilli|aloo|gulab|rasmalai|rogan|chole|butter|kadai|veg|chicken|mutton|prawn|fish|lemon|dabeli)\b)/gi, "ek "],
];
export const correctHeard = (text: string) => MISHEARD.reduce((t, [from, to]) => t.replace(from, to), text);

/** What to tell the user when listening fails. It used to stop without a word, which looked broken. */
export function voiceProblem(error: string | undefined, brave: boolean): string {
  switch (error) {
    case "aborted": return ""; // stopped on purpose
    case "no-speech": return "I didn't hear anything. Tap the microphone and try again.";
    case "no-words": return "I didn't catch that. Tap the microphone and say it again, or type here."; // heard a voice, understood nothing
    case "audio-capture": return "No microphone found. Connect one, or type your order.";
    case "not-allowed": return "The microphone is blocked. Allow it for this site next to the address bar, then try again.";
    default: // "network", "service-not-allowed": Brave has the button but not the speech service behind it
      return brave
        ? "Brave doesn't support voice recognition. Open Twiggy in Chrome to order by voice, or type here."
        : "Voice recognition couldn't connect. Check your internet, try Chrome, or type here.";
  }
}

export function useSpeechInput(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [hearing, setHearing] = useState(""); // the words so far, shown while speaking
  const [problem, setProblem] = useState("");
  const rec = useRef<Recognition | null>(null);
  const stopped = useRef(false); // by the user, with the button
  const callback = useRef(onFinal);
  callback.current = onFinal;
  // Checked once, not on every render (constructing a recogniser is not free).
  const [supported] = useState(() => typeof window !== "undefined" && createRecognition() !== null);

  // Gone from the screen: let go of it first, so a last result can't be sent from a chat that is gone.
  useEffect(() => () => {
    const r = rec.current;
    rec.current = null;
    r?.abort();
  }, []);

  const start = useCallback(() => {
    const r = createRecognition();
    if (!r) return;
    if ("speechSynthesis" in window) speechSynthesis.cancel(); // or it would hear Genie reading aloud
    let heard = "";
    let failed = false;
    stopped.current = false;
    setProblem("");
    setHearing("");
    r.lang = "en-IN"; // Indian English handles Hinglish food names well
    r.interimResults = true;
    r.continuous = false;
    r.onresult = (e) => {
      heard = Array.from(e.results).map((res) => res[0]?.transcript ?? "").join(" ").replace(/\s+/g, " ").trim();
      heard = correctHeard(heard);
      if (rec.current === r) setHearing(heard);
    };
    r.onerror = (e) => {
      if (rec.current === r) setProblem(voiceProblem(e.error, "brave" in navigator));
      heard = "";
      failed = true;
    };
    // Sent once, at the end: some phones report the final words more than once.
    r.onend = () => {
      if (rec.current !== r) return;
      rec.current = null;
      setListening(false);
      setHearing("");
      if (heard) callback.current(heard);
      else if (!failed && !stopped.current) setProblem(voiceProblem("no-words", false)); // browsers report no error for this
    };
    rec.current = r;
    try {
      r.start();
      setListening(true);
    } catch {
      rec.current = null;
      setProblem(voiceProblem(undefined, false));
    }
  }, []);

  const stop = useCallback(() => {
    stopped.current = true;
    rec.current?.stop();
  }, []);
  const clearProblem = useCallback(() => setProblem(""), []);

  return { supported, listening, hearing, problem, clearProblem, start, stop };
}

type Voice = Pick<SpeechSynthesisVoice, "name" | "lang">;

/**
 * Genie's voice: Heera on Windows, chosen by ear. Taking the first en-IN voice gave Ravi instead.
 * Devices without Heera get the best Hindi or Indian English voice they have.
 */
export function pickVoice<V extends Voice>(voices: V[]): V | undefined {
  const lang = (v: V) => v.lang.replace("_", "-"); // Android writes hi_IN
  const wanted: ((v: V) => boolean)[] = [
    (v) => /heera/i.test(v.name), // Windows, in every browser
    (v) => lang(v) === "hi-IN" && /natural/i.test(v.name), // Edge elsewhere
    (v) => lang(v) === "hi-IN" && /google/i.test(v.name), // Chrome elsewhere
    (v) => lang(v) === "hi-IN", // phones and Macs
    (v) => lang(v) === "en-IN" && /natural/i.test(v.name),
    (v) => lang(v) === "en-IN",
  ];
  for (const fits of wanted) {
    const voice = voices.find(fits);
    if (voice) return voice;
  }
  return undefined;
}

/**
 * A reply as it should sound: no symbols or order numbers. The user's address is left out too:
 * it is on the preview card, and Google's and Edge's online voices send the text to their servers.
 */
export function spokenText(text: string, address = "") {
  const own = address.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (own ? text.replace(new RegExp(`(?:,\\s*|\\s+(?:to|at|for)\\s+|\\s*)${own}`, "gi"), "") : text)
    .replace(/[*`#]/g, "").replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
    .split("\n").filter((line) => !/deliver(y|ing)?\s*(to|address)\b/i.test(line)).join("\n")
    .replace(/\(?[ \t]*(?:order id:?[ \t]*)?\bord_[\w-]+[ \t]*\)?/gi, "")
    .replace(/₹\s?(\d[\d,]*(?:\.\d+)?)/g, "$1 rupees")
    .replace(/(\d)\s?[x×](?=\s)/gi, "$1").replace(/[x×]\s?(\d)/g, "$1")
    .replace(/\(?\byes\s?\/\s?no\b\)?/gi, "Yes or no?")
    .replace(/\b(?:Delivery )?ETA:?/g, "Arriving in").replace(/~\s?(?=\d)/g, "about ")
    .replace(/^[ \t]*[-•](?:[ \t]+|$)/gm, "").replace(/\s*[—–]\s*/g, ", ")
    .replace(/[ \t]{2,}/g, " ").trim();
}

// Browsers load their voices late: asking once now means the first reply already gets the right one.
if (typeof speechSynthesis !== "undefined") speechSynthesis.getVoices();

export function speak(text: string, address?: string) {
  if (!("speechSynthesis" in window)) return;
  const voice = pickVoice(speechSynthesis.getVoices());
  speechSynthesis.cancel();
  // One utterance per sentence: Chrome cuts long utterances off after about 15 seconds.
  for (const sentence of spokenText(text, address).split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => /[\p{L}\d]/u.test(s))) {
    const u = new SpeechSynthesisUtterance(sentence);
    u.lang = voice?.lang ?? "en-IN";
    if (voice) u.voice = voice;
    speechSynthesis.speak(u);
  }
}
