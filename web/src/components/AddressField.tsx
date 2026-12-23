// The delivery address in the sign-up and profile forms: what is saved, and a button to the map.
import { useState, type ComponentType } from "react";
import type { Meta } from "../api";
import type { ProfileDraft } from "./ProfileFields";
import { MapPinIcon } from "./Icons";
import { label } from "./ui";

type PickerProps = { meta: Meta; draft: ProfileDraft; onClose: () => void; onSave: (a: Partial<ProfileDraft>) => void };

export function AddressField({ meta, draft, onChange }: { meta: Meta; draft: ProfileDraft; onChange: (d: ProfileDraft) => void }) {
  const [open, setOpen] = useState(false);
  // The map code is only downloaded when it is needed. That can fail (offline, or a tab left
  // open while a new version went live), and the form must survive it.
  const [Picker, setPicker] = useState<ComponentType<PickerProps> | null>(null);
  const [failed, setFailed] = useState(false);
  const openMap = () => {
    setOpen(true);
    setFailed(false);
    if (!Picker) import("./AddressPicker").then((m) => setPicker(() => m.default), () => { setOpen(false); setFailed(true); });
  };
  const set = draft.address_line !== "";
  return (
    <div>
      <div className={label} id="address-label">Delivery address</div>
      <div className="mt-1.5 flex items-start gap-3">
        <MapPinIcon size={20} className="mt-0.5 text-brand-700" />
        <p className="min-w-0 flex-1 break-words text-[15px]">
          {set ? <>{draft.address_line}<span className="block text-sm text-stone-500">{draft.city}</span></> : <span className="text-stone-500">We need this to deliver your food</span>}
        </p>
        <button type="button" onClick={openMap} aria-describedby="address-label" className="shrink-0 text-[15px] font-medium text-brand-700 underline-offset-4 hover:underline">
          {set ? "Change" : "Choose on map"}
        </button>
      </div>
      {open && !Picker && <p role="status" className="mt-2 text-sm text-stone-500">Opening the map…</p>}
      {failed && <p role="alert" className="mt-2 text-sm text-red-700">The map couldn't load. Check your connection and try again. If it still won't open, reload the page.</p>}
      {open && Picker && <Picker meta={meta} draft={draft} onClose={() => setOpen(false)} onSave={(a) => { onChange({ ...draft, ...a }); setOpen(false); }} />}
    </div>
  );
}
