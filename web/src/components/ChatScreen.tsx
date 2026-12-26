// Genie chat: streaming replies, a readable tool-call trace, preview and order
// cards, a live cart panel, time-of-day suggestions and voice in/out.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, NetworkError, streamSse, type Cart, type Order, type Preview, type User } from "../api";
import { useCartEditor } from "../cartEditor";
import { CUT_OFF, loadTurns, saveTurns, sessionKey, type ToolEntry, type Turn } from "../chatStore";
import { CartBar, CartPanel } from "./CartPanel";
import { OrderTracker } from "./OrderTracker";
import { DISH_TOOLS, DishCards, dishesFromTools } from "./DishCards";
import { PreviewSummary } from "./PreviewSummary";
import { ArrowUpIcon, CheckCircleIcon, ChevronDownIcon, IconSwap, CloudIcon, CloudSunIcon, FogIcon, Logo, MicIcon, MoonIcon, PlusIcon, RainIcon, ShieldIcon, SnowIcon, SpinnerIcon, StopIcon, StormIcon, SunIcon, VolumeIcon, VolumeOffIcon, XCircleIcon } from "./Icons";
import { ReorderCard } from "./ReorderCard";
import { iconButton } from "./ui";
import { speak, useSpeechInput } from "../voice";

/** The server's limit on one chat message (server/http/chat.ts). */
export const MAX_MESSAGE_LENGTH = 2000;
const ORDER_TOOLS = new Set(["place_order", "track_order", "cancel_order"]);

/**
 * A preview's Yes/No are live only while it is the newest preview, its reply has finished,
 * and the user has not moved on: any later user message (a "no", a new question, a typed "yes")
 * or a later placed order answers it. Tracking or cancelling an older order is not an answer,
 * and neither is a message that failed before Genie did anything ("Can't reach Twiggy… try
 * again"): the buttons stay, to try again with. A reply cut off halfway may have ordered, so
 * that one does count.
 */
export function previewAnswered(turns: Turn[], i: number): boolean {
  const failed = (t?: Turn) => t?.role === "assistant" && t.done && !!t.error && t.error !== CUT_OFF && !t.text && t.tools.length === 0;
  return turns.some((t, k) => k > i && (t.role === "user" ? !failed(turns[k + 1]) : t.orderFrom === "place_order"));
}

/** Which order tool produced an `order` event: the latest such tool call in the turn so far. */
export function orderSource(tools: ToolEntry[]): string | undefined {
  for (let k = tools.length - 1; k >= 0; k--) if (ORDER_TOOLS.has(tools[k].name)) return tools[k].name;
  return undefined;
}

interface Suggestions { meal: string; weather: { temperatureC: number; summary: string; mood: string; place: string } | null; chips: string[] }

/** "partly cloudy" -> "It's partly cloudy in Indiranagar", with a matching icon: a mood line, not a forecast. The hour is India's, where the food goes. */
export function weatherLine(w: NonNullable<Suggestions["weather"]>, now = new Date()) {
  const hour = (now.getUTCHours() + 5 + (now.getUTCMinutes() >= 30 ? 1 : 0)) % 24;
  const time = hour >= 5 && hour < 17 ? "day" : hour >= 17 && hour < 20 ? "evening" : "night";
  const dark = hour >= 18 || hour < 6;
  const phrase: Record<string, string> = {
    "clear sky": `a clear ${time}`, "partly cloudy": "partly cloudy", foggy: "foggy", drizzle: "drizzling",
    "light rain": "raining lightly", "heavy rain": "pouring", snow: "snowing", "rain showers": "showery",
    "snow showers": "snowing", thunderstorm: "stormy",
  };
  const Icon = /rain|drizzle|shower/.test(w.summary) ? RainIcon : /thunder/.test(w.summary) ? StormIcon : /snow/.test(w.summary) ? SnowIcon
    : /fog/.test(w.summary) ? FogIcon : w.summary === "clear sky" ? (dark ? MoonIcon : SunIcon) : /cloud/.test(w.summary) && !dark ? CloudSunIcon : CloudIcon;
  const place = w.place.split(",")[0];
  return { Icon, text: `It's ${phrase[w.summary] ?? w.summary} in ${place}` };
}

/** Four rows at most, always keeping the last ("What's my usual?"), so "Order again" stays on the first screen. */
const firstIdeas = (chips: string[]) => (chips.length > 4 ? [...chips.slice(0, 3), chips.at(-1)!] : chips);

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

/** What Genie did, in one line that opens into every call. The brief asks for visible tool calls. */
function ToolTrace({ tools, ms }: { tools: ToolEntry[]; ms?: number }) {
  if (!tools.length) return null;
  return (
    <details className="group mb-2 text-xs" open={tools.some((t) => t.ok === undefined)}>
      <summary className="flex cursor-pointer select-none list-none items-center gap-1 text-stone-500 hover:text-stone-800">
        <ChevronDownIcon size={16} className="-rotate-90 group-open:rotate-0" />
        <span className="min-w-0 truncate">{tools.length} tool call{tools.length > 1 ? "s" : ""}{ms === undefined ? "" : ` in ${(ms / 1000).toFixed(1)}s`}: {tools.map((t) => t.name).join(", ")}</span>
      </summary>
      <ol className="mt-1.5 space-y-1.5 pl-5">
        {tools.map((t) => (
          <li key={t.id} className="font-mono">
            <div className="flex items-start gap-1.5">
              <span aria-hidden className="mt-px">
                {t.ok === undefined ? <SpinnerIcon size={16} className="animate-spin text-stone-500 motion-reduce:animate-none" />
                  : t.ok ? <CheckCircleIcon size={16} className="text-green-600" />
                  : t.blockedBy ? <ShieldIcon size={16} className="text-amber-600" />
                  : <XCircleIcon size={16} className="text-red-600" />}
              </span>
              <span className="sr-only">{t.ok === undefined ? "running" : t.ok ? "succeeded" : t.blockedBy ? "blocked by safety check" : "failed"}:</span>
              <span>
                <span className="font-semibold text-stone-800">{t.name}</span>
                <span className="text-stone-500">({Object.keys(t.args).length ? JSON.stringify(t.args) : ""})</span>
                {t.summary && <span className={`block ${t.ok ? "text-stone-600" : "text-red-700"}`}>{t.summary}</span>}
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
    <div className="bill mt-2 text-sm">
      <PreviewSummary p={p} />
      <div className="mt-4 flex gap-2">
        <button disabled={disabled} onClick={() => onAnswer("yes")} className="press rounded-lg bg-brand-600 px-4 py-1.5 font-medium text-white hover:bg-brand-700 disabled:opacity-50">Yes, place it</button>
        <button disabled={disabled} onClick={() => onAnswer("no")} className="press rounded-lg border border-control bg-white px-4 py-1.5 hover:bg-stone-50 disabled:opacity-50">No</button>
      </div>
    </div>
  );
}

/** What the greeting says Genie will stick to, from the profile. */
export function knownAbout(user: Pick<User, "diet" | "allergens">): string {
  const avoid = user.allergens.join(", ").replace(/_/g, " ");
  if (user.diet === "nonveg" && !avoid) return "I know you're fine with non-veg.";
  const diet = { veg: "vegetarian", jain: "Jain", eggetarian: "vegetarian but eat egg", nonveg: "fine with non-veg" }[user.diet];
  return `I know you're ${diet}${avoid ? ` and avoid ${avoid}` : ""}. I'll never add anything that breaks that.`;
}

/** `active` is false while another tab is showing: the chat stays alive, so a reply in progress carries on. */
export function ChatScreen({ user, active = true }: { user: User; active?: boolean }) {
  const [turns, setTurns] = useState<Turn[]>(() => loadTurns(user.id));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [voiceOut, setVoiceOut] = useState(false);
  const [ideas, setIdeas] = useState<Suggestions | null>(null);
  // Screen readers hear each finished reply once (not every streamed token).
  const [announcement, setAnnouncement] = useState("");
  const sessionId = useRef<string | null>(sessionStorage.getItem(sessionKey(user.id)));
  const bottom = useRef<HTMLDivElement>(null);
  // The in-flight reply stream: aborted on "New chat" and on unmount, so a late event from the
  // old conversation can't restore its session or write into the new one.
  const inflight = useRef<AbortController | null>(null);
  const [cartError, setCartError] = useState("");
  const cartEdit = useCartEditor(setCart);
  // Said while Genie was still answering: keep it in the box instead of losing it.
  const speech = useSpeechInput((heard) => (busy || inflight.current ? setText(heard) : void send(heard)));

  useEffect(() => {
    if (!active) return; // on coming back, the cart, address or weather may have changed
    api<Cart>("/api/cart").then((c) => { setCart(c); setCartError(""); }).catch((err) => setCartError((err as Error).message));
    api<Suggestions>("/api/suggestions").then(setIdeas).catch(() => {});
  }, [active]);
  useEffect(() => {
    // Not on every streamed word: when a question is asked and when its reply is finished.
    const last = turns.at(-1);
    if (last?.role !== "assistant" || last.done || (!last.text && last.tools.length === 0)) saveTurns(user.id, turns);
  }, [turns]);
  useEffect(() => () => inflight.current?.abort(), []);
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
    // The ref as well as `busy`: two clicks in the same instant both still see busy=false.
    if (!msg || busy || inflight.current) return;
    setText("");
    setBusy(true);
    setAnnouncement("");
    setTurns((t) => [...t, { role: "user", text: msg }, { role: "assistant", text: "", tools: [], done: false }]);
    const ctrl = new AbortController();
    inflight.current = ctrl;
    // The last order preview on screen: a "yes" can only confirm that one (server/agent/genie.ts).
    const shown = [...turns].reverse().find((t) => t.role === "assistant" && t.preview);
    const seenPreview = shown?.role === "assistant" ? (shown.preview?.confirmation_id ?? null) : null;
    let reply = "";
    let failure = "";
    let finished = false;
    try {
      await streamSse("/api/chat", { body: { message: msg, session_id: sessionId.current ?? undefined, seen_preview: seenPreview }, signal: ctrl.signal }, (_event, e) => {
        if (ctrl.signal.aborted || !e || typeof e !== "object") return;
        switch (e.type) {
          case "session":
            sessionId.current = e.id;
            sessionStorage.setItem(sessionKey(user.id), e.id);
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
            updateLast((t) => ({ ...t, tools: t.tools.map((x) => (x.id === e.id ? { ...x, ok: e.ok, summary: e.summary, blockedBy: e.blockedBy, ...(e.ok && DISH_TOOLS.has(e.name) ? { data: e.data } : {}) } : x)) }));
            break;
          case "cart":
            setCart(e.cart);
            break;
          case "preview":
            updateLast((t) => ({ ...t, preview: e.preview }));
            break;
          case "order":
            updateLast((t) => ({ ...t, order: e.order, orderFrom: orderSource(t.tools) }));
            break;
          case "error":
            failure = e.message;
            updateLast((t) => ({ ...t, error: e.message }));
            break;
          case "done":
            finished = true;
            updateLast((t) => ({ ...t, metrics: e.metrics }));
            break;
        }
      });
      // The stream closed without saying it was done: the server or the connection died mid-reply.
      if (!finished && !failure && !ctrl.signal.aborted) {
        failure = CUT_OFF;
        updateLast((t) => ({ ...t, error: CUT_OFF }));
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        // An ApiError is a clear refusal; anything else may have cut the reply off halfway.
        failure = err instanceof ApiError || err instanceof NetworkError ? err.message : CUT_OFF;
        updateLast((t) => ({ ...t, error: failure }));
      }
    } finally {
      // An aborted stream belongs to a chat that is gone: leave the new one alone.
      if (!ctrl.signal.aborted) {
        if (inflight.current === ctrl) inflight.current = null;
        updateLast((t) => ({ ...t, done: true }));
        setBusy(false);
        setAnnouncement([reply.trim() && `Genie: ${reply.trim()}`, failure].filter(Boolean).join(" ") || "Genie replied.");
        if (voiceOut && reply) speak(reply, user.address?.line);
      }
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(text);
  };

  const newChat = () => {
    inflight.current?.abort();
    inflight.current = null;
    setBusy(false);
    setAnnouncement("");
    sessionId.current = null;
    sessionStorage.removeItem(sessionKey(user.id));
    setTurns([]);
  };

  const lastPreviewIndex = turns.map((t) => t.role === "assistant" && !!t.preview).lastIndexOf(true);

  return (
    <div className="grid h-full grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="flex min-h-0 min-w-0 flex-col">
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-2xl space-y-4">
            {turns.length === 0 && (
              <div className="sm:pt-10">
                <Logo size={56} className="mb-3 max-sm:hidden" />{/* on a phone the header lamp sits right above this */}
                <h2 className="text-balance break-words text-2xl font-semibold tracking-tight break-words">Namaste {user.name.split(" ")[0]}! What are you craving?</h2>
                <p className="mt-1.5 max-w-prose text-[15px] text-stone-600">
                  {knownAbout(user)}
                </p>
                {ideas?.weather && (() => {
                  const { Icon, text } = weatherLine(ideas.weather);
                  return (
                    <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-stone-500">
                      <Icon size={16} /> {text}
                    </p>
                  );
                })()}
                <div className="mt-6 flex flex-col gap-x-10 gap-y-7 md:flex-row md:items-start">
                  <ul aria-label="Ideas to start with" className="min-w-0 flex-1 divide-y divide-line border-y border-line">
                    {firstIdeas(ideas?.chips ?? [...suggestions(), "What's my usual?"]).map((s) => (
                      <li key={s}>
                        <button onClick={() => send(s)} className="group flex w-full items-center justify-between gap-3 py-3 text-left text-[15px] hover:text-brand-700">
                          {s}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <ReorderCard cart={cart} onCart={setCart} />
                </div>
              </div>
            )}
            {turns.map((t, i) =>
              t.role === "user" ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-brand-600 px-4 py-2 text-white">{t.text}</div>
                </div>
              ) : (
                <div key={i}>
                  <ToolTrace tools={t.tools} ms={t.done ? t.metrics?.latencyMs : undefined} />
                  {(t.text || !t.done) && (
                    <div className="text-[15px] leading-relaxed">
                      {t.text ? <RichText text={t.text} /> : <span className="typing" aria-label="Genie is thinking"><span>●</span><span>●</span><span>●</span></span>}
                    </div>
                  )}
                  {t.done && !t.preview && !t.order && <DishCards dishes={dishesFromTools(t.tools)} onCart={setCart} />}
                  {t.preview && <PreviewCard p={t.preview} onAnswer={send} disabled={busy || i !== lastPreviewIndex || !t.done || previewAnswered(turns, i)} />}
                  {t.order && <OrderTracker key={t.order.order_id} initial={t.order} />}
                  {t.error && <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{t.error}</p>}
                </div>
              ),
            )}
            <div ref={bottom} />
          </div>
        </div>
        <CartBar cart={cart} edit={cartEdit} locked={busy} />
        <form onSubmit={submit} className="px-4 pb-4 pt-2">
          {speech.problem && <p role="alert" className="mx-auto mb-2 max-w-2xl px-3 text-sm text-red-700">{speech.problem}</p>}
          {/* One field holds everything: the icons are the same size and sit on the same line. */}
          <div className="mx-auto flex max-w-2xl items-center gap-0.5 rounded-full border border-control bg-white p-1 focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-100">
            <button type="button" onClick={newChat} disabled={busy} title="New chat" className={iconButton} aria-label="New chat"><PlusIcon size={20} /></button>
            <input value={speech.hearing || text} onChange={(e) => { setText(e.target.value); speech.clearProblem(); }} readOnly={speech.listening} disabled={busy} aria-label="Message Genie" maxLength={MAX_MESSAGE_LENGTH}
              placeholder={speech.listening ? "Listening…" : "Ask for a dish"}
              className="h-10 min-w-0 flex-1 bg-transparent px-2 focus:outline-none" />
            <button type="button" onClick={() => setVoiceOut(!voiceOut)} aria-pressed={voiceOut} aria-label="Read replies aloud"
              title={voiceOut ? "Genie reads replies aloud. Click to mute." : "Read Genie's replies aloud"}
              className={`${iconButton} ${voiceOut ? "!text-brand-700" : ""}`}>
              <IconSwap on={voiceOut} onIcon={<VolumeIcon size={20} />} offIcon={<VolumeOffIcon size={20} />} />
            </button>
            {speech.supported && (
              <button type="button" onClick={speech.listening ? speech.stop : speech.start}
                aria-label={speech.listening ? "Stop listening" : "Speak your order"} title={speech.listening ? "Stop listening" : "Speak your order"}
                className={`${iconButton} ${speech.listening ? "bg-red-100 !text-red-700" : ""}`}>
                <IconSwap on={speech.listening} onIcon={<StopIcon size={20} />} offIcon={<MicIcon size={20} />} />
              </button>
            )}
            <button disabled={busy || !text.trim()} aria-label="Send" title="Send"
              className="press ml-1 grid size-10 shrink-0 place-items-center rounded-full bg-brand-600 text-white hover:bg-brand-700 disabled:bg-stone-200 disabled:text-stone-500"><ArrowUpIcon size={20} /></button>
          </div>
        </form>
      </section>
      <CartPanel cart={cart} error={cartError} edit={cartEdit} locked={busy} />
    </div>
  );
}
