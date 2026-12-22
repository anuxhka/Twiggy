// Voice ordering (bonus): speech in via the browser's Web Speech API,
// speech out via speechSynthesis. No server or API key involved.
import { useCallback, useEffect, useRef, useState } from "react";

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null; onerror: (() => void) | null;
  start(): void; stop(): void;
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
  const supported = typeof window !== "undefined" && createRecognition() !== null;

  useEffect(() => () => rec.current?.stop(), []);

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

export function speak(text: string) {
  if (!("speechSynthesis" in window)) return;
  const clean = text.replace(/\*\*/g, "").replace(/₹/g, "rupees ");
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = "en-IN";
  const voice = speechSynthesis.getVoices().find((v) => v.lang === "en-IN");
  if (voice) u.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
