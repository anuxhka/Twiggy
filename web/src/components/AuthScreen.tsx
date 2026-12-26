import { useState, type FormEvent } from "react";
import { api, type Meta, type User } from "../api";
import { ADDRESS_MISSING, PhoneField, ProfileFields, type ProfileDraft } from "./ProfileFields";
import { input, label, primary } from "./ui";
import { Logo } from "./Icons";

// The public demo account (seeded by server/db/seed.ts), filled in so judges can log in with one click.
export const DEMO = { email: "demo@twiggy.app", password: "genie-demo-2026" };

export function AuthScreen({ meta, notice = "", onAuthed }: { meta: Meta; notice?: string; onAuthed: (token: string, user: User) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState(DEMO.email);
  const [password, setPassword] = useState(DEMO.password);

  // Signing up starts with empty fields; going back to log in brings the demo login back.
  const switchMode = (m: "login" | "signup") => {
    setMode(m);
    setError("");
    const isDemo = email === DEMO.email && password === DEMO.password;
    if (m === "signup" && isDemo) {
      setEmail("");
      setPassword("");
    } else if (m === "login" && !email && !password) {
      setEmail(DEMO.email);
      setPassword(DEMO.password);
    }
  };
  const [draft, setDraft] = useState<ProfileDraft>({ name: "", phone: "", diet: "veg", allergens: [], budget: 500, city: "Bengaluru", locality: "", address_line: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (mode === "signup" && !draft.address_line) return setError(ADDRESS_MISSING);
    setError("");
    setBusy(true);
    try {
      const r = mode === "login"
        ? await api<{ token: string; user: User }>("/api/auth/login", { body: { email, password } })
        : await api<{ token: string; user: User }>("/api/auth/signup", { body: { email, password, ...draft } });
      onAuthed(r.token, r.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh px-4 py-10 sm:py-14">
      <div className={`mx-auto ${mode === "login" ? "max-w-sm" : "max-w-xl"}`}>
        <div className="mb-8 text-center">
          <div className="flex justify-center"><Logo size={56} /></div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">Twiggy<span className="text-brand-600 dark:text-brand-500">Genie</span></h1>
          <p className="mt-1 text-stone-600">Tell Genie what you feel like eating. It handles the rest, safely.</p>
        </div>
        {notice && <p role="status" className="mb-6 text-center text-sm text-stone-700">{notice}</p>}
        <form onSubmit={submit}>
          <div className="mb-6 grid grid-cols-2 rounded-lg bg-stone-100 p-1 text-sm" role="tablist">
            {(["login", "signup"] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => switchMode(m)}
                className={`rounded py-2 ${mode === m ? "bg-raised font-medium shadow-sm dark:bg-stone-200 dark:shadow-none" : "text-stone-600"}`}>
                {m === "login" ? "Log in" : "Sign up"}
              </button>
            ))}
          </div>
          <div className="grid gap-5">
            {mode === "signup" && (
              <label className={label}>Name<input className={input} required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            )}
            <label className={label}>Email<input className={input} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            {mode === "signup" && <PhoneField value={draft.phone ?? ""} onChange={(phone) => { setDraft({ ...draft, phone }); setError(""); }} />}
            <label className={label}>Password
              <input className={input} type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "login" ? "current-password" : "new-password"}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {mode === "signup" && <ProfileFields meta={meta} draft={draft} onChange={(d) => { setDraft(d); setError(""); }} />}
          </div>
          {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button disabled={busy} className={`mt-7 h-11 w-full ${primary}`}>
            {busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}
          </button>
          {mode === "login" && (
            <p className="mt-3 text-center text-xs text-stone-500">The demo account is filled in: <span className="whitespace-nowrap">demo@twiggy.app</span> / <span className="whitespace-nowrap">genie-demo-2026</span></p>
          )}
        </form>
      </div>
    </div>
  );
}
