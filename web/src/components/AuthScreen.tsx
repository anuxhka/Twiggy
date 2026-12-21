import { useState, type FormEvent } from "react";
import { api, type Meta, type User } from "../api";
import { ProfileFields, input, label, type ProfileDraft } from "./ProfileFields";

export function AuthScreen({ meta, onAuthed }: { meta: Meta; onAuthed: (token: string, user: User) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [draft, setDraft] = useState<ProfileDraft>({ name: "", diet: "veg", allergens: [], budget: 500, city: "Bengaluru", locality: "", address_line: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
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
    <div className="min-h-dvh bg-gradient-to-b from-brand-50 to-stone-50 px-4 py-10">
      <div className="mx-auto max-w-xl">
        <div className="mb-6 text-center">
          <div className="text-4xl" aria-hidden>🧞</div>
          <h1 className="mt-2 text-2xl font-semibold">Twiggy Genie</h1>
          <p className="mt-1 text-stone-600">Tell Genie what you feel like eating. It handles the rest, safely.</p>
        </div>
        <form onSubmit={submit} className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
          <div className="mb-5 grid grid-cols-2 rounded-lg bg-stone-100 p-1 text-sm" role="tablist">
            {(["login", "signup"] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
                className={`rounded-md py-1.5 ${mode === m ? "bg-white font-medium shadow-sm" : "text-stone-600"}`}>
                {m === "login" ? "Log in" : "Sign up"}
              </button>
            ))}
          </div>
          <div className="grid gap-4">
            {mode === "signup" && (
              <label className={label}>Name<input className={input} required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            )}
            <label className={label}>Email<input className={input} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            <label className={label}>Password
              <input className={input} type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "login" ? "current-password" : "new-password"}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {mode === "signup" && <ProfileFields meta={meta} draft={draft} onChange={setDraft} />}
          </div>
          {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button disabled={busy} className="mt-5 w-full rounded-lg bg-brand-600 py-2.5 font-medium text-white hover:bg-brand-700 disabled:opacity-60">
            {busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}
          </button>
          {mode === "login" && (
            <p className="mt-3 text-center text-xs text-stone-500">Demo login: demo@twiggy.app / genie-demo-2026</p>
          )}
        </form>
      </div>
    </div>
  );
}
