import { useState, type FormEvent } from "react";
import { api, type Meta, type User } from "../api";
import { ProfileFields, input, label, type ProfileDraft } from "./ProfileFields";

export function ProfileScreen({ user, meta, onSaved }: { user: User; meta: Meta; onSaved: (u: User) => void }) {
  const [draft, setDraft] = useState<ProfileDraft>({
    name: user.name, diet: user.diet, allergens: user.allergens, budget: user.budget, city: user.city,
    locality: user.address.locality, address_line: user.address.line,
  });
  const [status, setStatus] = useState("");

  const save = async (e: FormEvent) => {
    e.preventDefault();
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
      <form onSubmit={save} className="mx-auto max-w-xl rounded-2xl border border-stone-200 bg-white p-6">
        <h1 className="text-xl font-semibold">Profile</h1>
        <p className="mt-1 text-sm text-stone-600">Your diet and allergies are enforced by Twiggy's servers on every order, from Genie or any AI assistant you connect.</p>
        <div className="mt-5 grid gap-4">
          <label className={label}>Name<input className={input} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
          <ProfileFields meta={meta} draft={draft} onChange={setDraft} />
        </div>
        <button className="mt-5 rounded-lg bg-brand-600 px-5 py-2 font-medium text-white hover:bg-brand-700">Save</button>
        {status && <p role="status" className="mt-3 text-sm text-stone-700">{status}</p>}
      </form>
    </div>
  );
}
