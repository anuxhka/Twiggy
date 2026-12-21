// Diet / allergens / city / locality / budget fields, shared by sign-up and the profile page.
import type { Meta } from "../api";

export interface ProfileDraft {
  name: string;
  diet: string;
  allergens: string[];
  budget: number;
  city: string;
  locality: string;
  address_line: string;
}

const DIET_LABELS: Record<string, string> = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
export const label = "block text-sm font-medium text-stone-700";
export const input = "mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100";

export function ProfileFields({ meta, draft, onChange }: { meta: Meta; draft: ProfileDraft; onChange: (d: ProfileDraft) => void }) {
  const set = <K extends keyof ProfileDraft>(k: K, v: ProfileDraft[K]) => onChange({ ...draft, [k]: v });
  const localities = meta.cities[draft.city] ?? [];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <fieldset className="sm:col-span-2">
        <legend className={label}>Diet</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {meta.diets.map((d) => (
            <label key={d} className={`cursor-pointer rounded-full border px-3 py-1 text-sm ${draft.diet === d ? "border-brand-600 bg-brand-50 text-brand-700" : "border-stone-300"}`}>
              <input type="radio" name="diet" value={d} className="sr-only" checked={draft.diet === d} onChange={() => set("diet", d)} />
              {DIET_LABELS[d] ?? d}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="sm:col-span-2">
        <legend className={label}>Allergies</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {meta.allergens.map((a) => {
            const on = draft.allergens.includes(a);
            return (
              <label key={a} className={`cursor-pointer rounded-full border px-3 py-1 text-sm ${on ? "border-red-500 bg-red-50 text-red-700" : "border-stone-300"}`}>
                <input type="checkbox" className="sr-only" checked={on}
                  onChange={() => set("allergens", on ? draft.allergens.filter((x) => x !== a) : [...draft.allergens, a])} />
                {a.replace("_", " ")}
              </label>
            );
          })}
        </div>
      </fieldset>
      <label className={label}>
        City
        <select className={input} value={draft.city} onChange={(e) => onChange({ ...draft, city: e.target.value, locality: "" })}>
          {Object.keys(meta.cities).map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      <label className={label}>
        Area
        <select className={input} value={draft.locality || localities[0]?.name} onChange={(e) => set("locality", e.target.value)}>
          {localities.map((l) => <option key={l.name}>{l.name}</option>)}
        </select>
      </label>
      <label className={label}>
        Address line <span className="font-normal text-stone-400">(optional)</span>
        <input className={input} value={draft.address_line} maxLength={200} placeholder="Flat, building, street"
          onChange={(e) => set("address_line", e.target.value)} />
      </label>
      <label className={label}>
        Usual budget (₹)
        <input className={input} type="number" min={50} max={100000} value={draft.budget} onChange={(e) => set("budget", Number(e.target.value))} />
      </label>
    </div>
  );
}
