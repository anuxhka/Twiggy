// Address / diet / allergens / budget fields, shared by sign-up and the profile page.
import type { ReactNode } from "react";
import type { Meta } from "../api";
import { AddressField } from "./AddressField";
import { CheckIcon } from "./Icons";
import { input, label, Select } from "./ui";

export interface ProfileDraft {
  name: string;
  phone?: string;
  diet: string;
  allergens: string[];
  budget: number;
  city: string;
  locality: string;
  /** The full address. Empty until one is picked on the map; the forms don't submit without it. */
  address_line: string;
  address_flat?: string;
  lat?: number;
  lng?: number;
}

export const ADDRESS_MISSING = "Add your delivery address so we know where to bring the food.";

const DIETS: Record<string, string> = { veg: "Vegetarian", eggetarian: "Vegetarian plus egg", jain: "Jain", nonveg: "Non-vegetarian" };
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace("_", " ");

// The checkbox itself is visually hidden, so the row shows keyboard focus and a drawn mark,
// ticked (not just coloured) when chosen.
const row = "flex cursor-pointer items-center gap-2.5 whitespace-nowrap rounded-md py-1.5 text-[15px] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500";
const mark = (on: boolean) =>
  `grid size-5 shrink-0 place-items-center rounded border ${on ? "border-brand-600 bg-brand-600 text-white" : "border-control"}`;

/** "+919876543210" as people read it: "98765 43210" (the +91 stands in front of the box). */
export const localPhone = (p: string) => p.replace(/^\+91(\d{5})(\d{5})$/, "$1 $2");

export function PhoneField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className={label}>Phone number<span className="ml-2 font-normal text-stone-500">Optional</span>
      <span className="relative block sm:max-w-80">
        <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[15px] font-normal text-stone-500">+91</span>
        <input className={`${input} pl-12 tabular-nums`} type="tel" inputMode="tel" autoComplete="tel-national" maxLength={20} value={value} onChange={(e) => onChange(e.target.value)} />
      </span>
    </label>
  );
}

function Options({ legend, hint, children }: { legend: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className={label}>{legend}{hint && <span className="ml-2 font-normal text-stone-500">{hint}</span>}</legend>
      <div className="mt-1.5 grid grid-cols-2 gap-x-2 sm:grid-cols-4">{children}</div>
    </fieldset>
  );
}

export function ProfileFields({ meta, draft, onChange }: { meta: Meta; draft: ProfileDraft; onChange: (d: ProfileDraft) => void }) {
  const set = <K extends keyof ProfileDraft>(k: K, v: ProfileDraft[K]) => onChange({ ...draft, [k]: v });
  return (
    <div className="grid gap-6">
      <AddressField meta={meta} draft={draft} onChange={onChange} />
      <label className={label}>
        Diet
        <Select className="mt-1.5 sm:max-w-80" value={draft.diet} onChange={(e) => set("diet", e.target.value)}>
          {Object.entries(DIETS).filter(([d]) => meta.diets.includes(d)).map(([d, text]) => <option key={d} value={d}>{text}</option>)}
        </Select>
      </label>
      <Options legend="Allergies" hint="Tick all that apply">
        {meta.allergens.map((a) => {
          const on = draft.allergens.includes(a);
          return (
            <label key={a} className={row}>
              <input type="checkbox" className="sr-only" checked={on}
                onChange={() => set("allergens", on ? draft.allergens.filter((x) => x !== a) : [...draft.allergens, a])} />
              <span aria-hidden className={mark(on)}>{on && <CheckIcon size={14} strokeWidth="3" />}</span>
              {sentence(a)}
            </label>
          );
        })}
      </Options>
      <label className={label}>
        Usual budget per order (₹)
        <input className={`${input} max-w-40 tabular-nums`} type="number" inputMode="numeric" required min={50} max={100000} value={draft.budget || ""} onChange={(e) => set("budget", Number(e.target.value))} />
      </label>
    </div>
  );
}
