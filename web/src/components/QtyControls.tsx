// Fewer, more, or none of a dish: the same three controls beside every item that can be changed.
import { MinusIcon, PlusIcon, TrashIcon } from "./Icons";

/** The server's limit for one dish (MAX_QUANTITY_PER_ITEM in server/domain/cart.ts). */
const MAX = 20;
const round = "press grid size-10 shrink-0 place-items-center rounded-full text-stone-700 hover:bg-stone-100 disabled:opacity-40 lg:size-8";

/** Minus at 1 removes the dish, as in other food apps; `removable` adds a bin that does it in one go. */
export function QtyControls({ name, quantity, onChange, disabled = false, canAdd = true, removable = false }: {
  name: string; quantity: number; onChange: (quantity: number) => void; disabled?: boolean; canAdd?: boolean; removable?: boolean;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 text-sm font-medium">
      <div className="flex items-center rounded-full border border-control">
        <button type="button" onClick={() => onChange(quantity - 1)} disabled={disabled} className={round}
          aria-label={quantity === 1 ? `Remove ${name}` : `One less ${name}`}><MinusIcon size={16} /></button>
        <span className="min-w-6 text-center tabular-nums" aria-live="polite"><span className="sr-only">{name}: </span>{quantity}</span>
        <button type="button" onClick={() => onChange(quantity + 1)} disabled={disabled || !canAdd || quantity >= MAX} className={round}
          aria-label={`One more ${name}`}><PlusIcon size={16} /></button>
      </div>
      {removable && (
        <button type="button" onClick={() => onChange(0)} disabled={disabled} className={`${round} !text-stone-500 hover:!text-red-700`}
          aria-label={`Remove all ${name}`} title="Remove"><TrashIcon size={18} /></button>
      )}
    </div>
  );
}
