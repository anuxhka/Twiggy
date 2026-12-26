import { useState, type FormEvent } from "react";
import { api, type Meta, type User } from "../api";
import { DEMO } from "./AuthScreen";
import { ADDRESS_MISSING, localPhone, PhoneField, ProfileFields, type ProfileDraft } from "./ProfileFields";
import { input, label, primary } from "./ui";

export function ProfileScreen({ user, meta, onSaved, onDeleted }: { user: User; meta: Meta; onSaved: (u: User) => void; onDeleted: () => void }) {
  const isDemo = user.email === DEMO.email; // everyone shares it, so it has no place for a phone number
  const [draft, setDraft] = useState<ProfileDraft>({
    name: user.name, ...(isDemo ? {} : { phone: localPhone(user.phone ?? "") }), diet: user.diet, allergens: user.allergens, budget: user.budget, city: user.city,
    locality: user.address.locality, address_line: user.address.line,
    address_flat: user.address.flat, lat: user.address.lat, lng: user.address.lng,
  });
  const [status, setStatus] = useState("");

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft.address_line) return setStatus(ADDRESS_MISSING);
    setStatus("");
    try {
      const r = await api<{ user: User }>("/api/me", { method: "PUT", body: draft });
      onSaved(r.user);
      setStatus("Saved. Genie will use this from your next message.");
    } catch (err) {
      setStatus((err as Error).message);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6">
      <form onSubmit={save} className="mx-auto max-w-xl">
        <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
        <p className="mt-1 text-sm text-stone-600">Your diet and allergies are enforced by Twiggy's servers on every order, from Genie or any AI assistant you connect.</p>
        <div className="mt-7 grid gap-6">
          <label className={label}>Name<input className={input} required maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
          {!isDemo && <PhoneField value={draft.phone ?? ""} onChange={(phone) => { setDraft({ ...draft, phone }); setStatus(""); }} />}
          <ProfileFields meta={meta} draft={draft} onChange={(d) => { setDraft(d); setStatus(""); }} />
        </div>
        <button className={`mt-7 h-11 px-6 ${primary}`}>Save</button>
        {status && <p role="status" className="mt-3 text-sm text-stone-700">{status}</p>}
      </form>
      <DeleteAccount isDemo={isDemo} onDeleted={onDeleted} />
    </div>
  );
}

/** Two steps: the button only opens this form; deleting needs the password. */
function DeleteAccount({ isDemo, onDeleted }: { isDemo: boolean; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const close = () => {
    setOpen(false);
    setPassword("");
    setError("");
  };
  const remove = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/me", { method: "DELETE", body: { password } });
      onDeleted();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <section className="mx-auto mt-10 max-w-xl border-t border-line pb-4 pt-6" aria-labelledby="delete-title">
      <h2 id="delete-title" className="text-base font-semibold">Delete account</h2>
      <p className="mt-1 text-sm text-stone-600">
        {isDemo
          ? "Everyone shares this demo account, so it can't be deleted. Sign up for your own to try this."
          : "Removes your profile, address, phone number, cart, orders, group orders and chats with Genie. AI assistants you connected stop working. This can't be undone."}
      </p>
      {!isDemo && !open && (
        <button type="button" onClick={() => setOpen(true)} className="press mt-4 h-11 rounded-lg border border-control px-5 text-[15px] font-medium text-red-700 hover:bg-red-50">Delete my account</button>
      )}
      {open && (
        <form onSubmit={remove} className="mt-4">
          <label className={label}>Enter your password to confirm
            <input className={`${input} sm:max-w-80`} type="password" required autoFocus autoComplete="current-password" value={password} onChange={(e) => { setPassword(e.target.value); setError(""); }} />
          </label>
          {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
          <div className="mt-4 flex flex-wrap gap-3">
            <button disabled={busy} className="press h-11 rounded-lg bg-danger px-5 text-[15px] font-medium text-white disabled:opacity-50">{busy ? "Deleting…" : "Delete everything"}</button>
            <button type="button" onClick={close} disabled={busy} className="press h-11 rounded-lg border border-control px-5 text-[15px] font-medium hover:bg-stone-100 disabled:opacity-50">Keep my account</button>
          </div>
        </form>
      )}
    </section>
  );
}
