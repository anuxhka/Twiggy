// Voice ordering (bonus): speech in via the browser's Web Speech API,
// speech out via speechSynthesis. No server or API key involved.
import { useCallback, useEffect, useRef, useState } from "react";

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null; onerror: (() => void) | null;
  start(): void; stop(): void; abort(): void;
};

function createRecognition(): Recognition | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

export function useSpeechInput(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const callback = useRef(onFinal);
  callback.current = onFinal;
  // Checked once, not on every render (constructing a recogniser is not free).
  const [supported] = useState(() => typeof window !== "undefined" && createRecognition() !== null);

  // abort(), not stop(): stop() can still deliver a final result after the chat is gone.
  useEffect(() => () => rec.current?.abort(), []);

  const start = useCallback(() => {
    const r = createRecognition();
    if (!r) return;
    r.lang = "en-IN"; // Indian English handles Hinglish food names well
    r.interimResults = false;
    r.continuous = false;
    r.onresult = (e) => {
      const transcript = Array.from(e.results).map((res) => res[0]?.transcript ?? "").join(" ").trim();
      if (transcript) callback.current(transcript);
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    r.start();
    setListening(true);
  }, []);

  const stop = useCallback(() => {
    rec.current?.stop();
    setListening(false);
  }, []);

  return { supported, listening, start, stop };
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
