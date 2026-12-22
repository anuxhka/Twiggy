// Genie chat: streaming replies, a readable tool-call trace, preview and order
// cards, a live cart panel, time-of-day suggestions and voice in/out.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, streamSse, type Cart, type Order, type Preview, type User } from "../api";
import { CartPanel } from "./CartPanel";
import { OrderTracker } from "./OrderTracker";
import { speak, useSpeechInput } from "../voice";

interface ToolEntry { id: string; name: string; args: Record<string, unknown>; ok?: boolean; summary?: string; blockedBy?: string }
type Turn =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; tools: ToolEntry[]; preview?: Preview; order?: Order; error?: string; done: boolean; metrics?: { toolCalls: number; latencyMs: number } };

interface Suggestions { meal: string; weather: { temperatureC: number; summary: string; mood: string; place: string } | null; chips: string[] }
const WEATHER_ICON: Record<string, string> = { rainy: "🌧️", hot: "☀️", cold: "🧣", pleasant: "⛅" };

/** Fallback if /api/suggestions is unavailable. */
function suggestions(now = new Date()): string[] {
  const h = now.getHours();
  if (h >= 5 && h < 11) return ["A quick South Indian breakfast under ₹200", "Something light and healthy", "Idli sambar, fastest delivery"];
  if (h >= 11 && h < 16) return ["Lunch under ₹300 in 30 minutes", "Biryani for two", "A light Jain-friendly lunch"];
  if (h >= 16 && h < 19) return ["A spicy evening snack", "Something sweet under ₹150", "Chaat that arrives fast"];
  return ["Dinner under ₹400", "Something spicy, top rated", "A dessert to end the day"];
}

/** Renders **bold** and line breaks; everything else stays plain text (no HTML injection). */
function RichText({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => (
        <p key={i} className={line.trim() ? "" : "h-2"}>
          {line.split(/(\*\*[^*]+\*\*)/g).map((part, j) => (part.startsWith("**") && part.endsWith("**") ? <strong key={j}>{part.slice(2, -2)}</strong> : part))}
        </p>
      ))}
    </>
  );
}

function ToolTrace({ tools }: { tools: ToolEntry[] }) {
  if (!tools.length) return null;
  return (
    <details className="mb-2 rounded-lg border border-stone-200 bg-stone-50 text-xs" open={tools.some((t) => t.ok === undefined)}>
      <summary className="cursor-pointer select-none px-3 py-1.5 text-stone-600">
        🔧 {tools.length} tool call{tools.length > 1 ? "s" : ""}: {tools.map((t) => t.name).join(" → ")}
      </summary>
      <ol className="space-y-1.5 px-3 pb-2">
        {tools.map((t) => (
          <li key={t.id} className="font-mono">
            <div className="flex items-start gap-1.5">
              <span aria-hidden>{t.ok === undefined ? "⏳" : t.ok ? "✅" : t.blockedBy ? "🛡️" : "⛔"}</span>
              <span>
                <span className="font-semibold text-stone-800">{t.name}</span>
                <span className="text-stone-500">({Object.keys(t.args).length ? JSON.stringify(t.args) : ""})</span>
                {t.summary && <span className={`block ${t.ok ? "text-stone-600" : "text-red-700"}`}>→ {t.summary}</span>}
              </span>
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

function PreviewCard({ p, onAnswer, disabled }: { p: Preview; onAnswer: (text: string) => void; disabled: boolean }) {
  return (
    <div className="mt-2 rounded-xl border border-brand-200 bg-brand-50 p-3 text-sm">
      <div className="font-medium">Order preview · {p.restaurant.name}</div>
      <ul className="mt-1.5 space-y-0.5">
        {p.items.map((i) => (
          <li key={i.dish_id} className="flex justify-between gap-4"><span>{i.quantity} × {i.name}</span><span>₹{i.line_total}</span></li>
        ))}
      </ul>
      <div className="mt-1.5 flex justify-between border-t border-brand-200 pt-1.5 font-semibold"><span>Total</span><span>₹{p.total}</span></div>
      <div className="mt-1 text-xs text-stone-600">Arrives in ~{p.eta_minutes} min · to {p.deliver_to}</div>
      {p.high_value && <div className="mt-1.5 rounded bg-amber-100 px-2 py-1 text-xs text-amber-900">Above ₹2,000: Genie will ask you to confirm twice.</div>}
      {!p.high_value && p.over_budget && <div className="mt-1.5 rounded bg-amber-100 px-2 py-1 text-xs text-amber-900">Above your usual budget of ₹{p.budget}.</div>}
      <div className="mt-2.5 flex gap-2">
        <button disabled={disabled} onClick={() => onAnswer("yes")} className="rounded-lg bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700 disabled:opacity-50">Yes, place it</button>
        <button disabled={disabled} onClick={() => onAnswer("no")} className="rounded-lg border border-stone-300 bg-white px-4 py-1.5 hover:bg-stone-50 disabled:opacity-50">No</button>
      </div>
    </div>
  );
}

export function ChatScreen({ user }: { user: User }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [voiceOut, setVoiceOut] = useState(false);
  const [ideas, setIdeas] = useState<Suggestions | null>(null);
  const sessionKey = `genie_session_${user.id}`;
  const sessionId = useRef<string | null>(sessionStorage.getItem(sessionKey));
  const bottom = useRef<HTMLDivElement>(null);
  const speech = useSpeechInput((heard) => send(heard));

  useEffect(() => {
    api<Cart>("/api/cart").then(setCart).catch(() => {});
    api<Suggestions>("/api/suggestions").then(setIdeas).catch(() => {});
  }, []);
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns]);

  const updateLast = (fn: (t: Extract<Turn, { role: "assistant" }>) => Extract<Turn, { role: "assistant" }>) =>
    setTurns((all) => {
      const copy = [...all];
      const last = copy[copy.length - 1];
      if (last?.role === "assistant") copy[copy.length - 1] = fn(last);
      return copy;
    });

  async function send(message: string) {
    const msg = message.trim();
    if (!msg || busy) return;
    setText("");
    setBusy(true);
    setTurns((t) => [...t, { role: "user", text: msg }, { role: "assistant", text: "", tools: [], done: false }]);
    let reply = "";
    try {
      await streamSse("/api/chat", { body: { message: msg, session_id: sessionId.current ?? undefined } }, (_event, e) => {
        switch (e.type) {
          case "session":
            sessionId.current = e.id;
            sessionStorage.setItem(sessionKey, e.id);
            break;
          case "text":
            reply += e.delta;
            updateLast((t) => ({ ...t, text: t.text + e.delta }));
            break;
          case "text_reset":
            reply = "";
            updateLast((t) => ({ ...t, text: "" }));
            break;
          case "tool_call":
            updateLast((t) => ({ ...t, tools: [...t.tools, { id: e.id, name: e.name, args: e.args }] }));
            break;
          case "tool_result":
            updateLast((t) => ({ ...t, tools: t.tools.map((x) => (x.id === e.id ? { ...x, ok: e.ok, summary: e.summary, blockedBy: e.blockedBy } : x)) }));
            break;
          case "cart":
            setCart(e.cart);
            break;
          case "preview":
            updateLast((t) => ({ ...t, preview: e.preview }));
            break;
          case "order":
            updateLast((t) => ({ ...t, order: e.order }));
            break;
          case "error":
            updateLast((t) => ({ ...t, error: e.message }));
            break;
          case "done":
            updateLast((t) => ({ ...t, metrics: e.metrics }));
            break;
        }
      });
    } catch (err) {
      updateLast((t) => ({ ...t, error: (err as Error).message }));
    } finally {
      updateLast((t) => ({ ...t, done: true }));
      setBusy(false);
      if (voiceOut && reply) speak(reply);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(text);
  };

  const newChat = () => {
    sessionId.current = null;
    sessionStorage.removeItem(sessionKey);
    setTurns([]);
  };

  const lastPreviewIndex = turns.map((t) => t.role === "assistant" && !!t.preview).lastIndexOf(true);

  return (
    <div className="grid h-full lg:grid-cols-[1fr_340px]">
      <section className="flex min-h-0 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-2xl space-y-4">
            {turns.length === 0 && (
              <div className="pt-10 text-center">
                <div className="text-4xl" aria-hidden>🧞</div>
                <h2 className="mt-2 text-xl font-semibold">Namaste {user.name.split(" ")[0]}! What are you craving?</h2>
                <p className="mt-1 text-sm text-stone-600">
                  I know you're {user.diet === "nonveg" ? "fine with non-veg" : user.diet}{user.allergens.length ? ` and avoid ${user.allergens.join(", ").replace(/_/g, " ")}` : ""}. I'll never add anything that breaks that.
                </p>
                {ideas?.weather && (
                  <p className="mt-2 text-sm text-stone-500">
                    {WEATHER_ICON[ideas.weather.mood]} {ideas.weather.temperatureC}°C, {ideas.weather.summary} in {ideas.weather.place}
                  </p>
                )}
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {(ideas?.chips ?? [...suggestions(), "What's my usual?"]).map((s) => (
                    <button key={s} onClick={() => send(s)} className="rounded-full border border-stone-300 bg-white px-3 py-1.5 text-sm hover:border-brand-500 hover:text-brand-700">{s}</button>
                  ))}
                </div>
              </div>
            )}
            {turns.map((t, i) =>
              t.role === "user" ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-brand-600 px-4 py-2 text-white">{t.text}</div>
                </div>
              ) : (
                <div key={i} className="max-w-[92%]">
                  <ToolTrace tools={t.tools} />
                  {(t.text || !t.done) && (
                    <div className="rounded-2xl rounded-bl-sm border border-stone-200 bg-white px-4 py-2.5 text-[15px] leading-relaxed">
                      {t.text ? <RichText text={t.text} /> : <span className="typing" aria-label="Genie is thinking"><span>●</span><span>●</span><span>●</span></span>}
                    </div>
                  )}
                  {t.preview && <PreviewCard p={t.preview} onAnswer={send} disabled={busy || i !== lastPreviewIndex || !t.done} />}
                  {t.order && <OrderTracker initial={t.order} />}
                  {t.error && <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{t.error}</p>}
                  {t.metrics && t.done && <p className="mt-1 text-[11px] text-stone-400">{t.metrics.toolCalls} tool calls · {(t.metrics.latencyMs / 1000).toFixed(1)}s</p>}
                </div>
              ),
            )}
            <div ref={bottom} />
          </div>
        </div>
        <form onSubmit={submit} className="border-t border-stone-200 bg-white px-4 py-3">
          <div className="mx-auto flex max-w-2xl items-center gap-2">
            <button type="button" onClick={newChat} title="New chat" className="rounded-lg px-2 py-2 text-stone-500 hover:bg-stone-100" aria-label="New chat">＋</button>
            {speech.supported && (
              <button type="button" onClick={speech.listening ? speech.stop : speech.start}
                aria-label={speech.listening ? "Stop listening" : "Speak your order"}
                className={`rounded-lg px-2.5 py-2 ${speech.listening ? "bg-red-100 text-red-700" : "text-stone-500 hover:bg-stone-100"}`}>
                {speech.listening ? "■" : "🎤"}
              </button>
            )}
            <input value={text} onChange={(e) => setText(e.target.value)} disabled={busy} aria-label="Message Genie"
              placeholder={speech.listening ? "Listening…" : "e.g. something spicy under ₹300 that arrives in 30 minutes"}
              className="min-w-0 flex-1 rounded-xl border border-stone-300 px-4 py-2.5 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100" />
            <label className="flex items-center gap-1 text-xs text-stone-500" title="Read Genie's replies aloud">
              <input type="checkbox" checked={voiceOut} onChange={(e) => setVoiceOut(e.target.checked)} /> 🔊
            </label>
            <button disabled={busy || !text.trim()} className="rounded-xl bg-brand-600 px-4 py-2.5 font-medium text-white hover:bg-brand-700 disabled:opacity-50">Send</button>
          </div>
        </form>
      </section>
      <CartPanel cart={cart} />
    </div>
  );
}
