import type { Cart } from "../api";
import { withPending, type CartEditor } from "../cartEditor";
import { QtyControls } from "./QtyControls";
import { CartIcon, ChevronDownIcon, SpiceLevel } from "./Icons";

const VEG_DOT: Record<string, string> = { veg: "border-green-600 after:bg-green-600", egg: "border-amber-500 after:bg-amber-500", nonveg: "border-red-600 after:bg-red-600" };
const VEG_LABEL: Record<string, string> = { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" };

interface CartProps {
  cart: Cart | null;
  /** The plus, minus and bin beside each dish. Without it the list is read-only. */
  edit?: CartEditor;
  /** True while Genie is replying: it may be changing the cart too. */
  locked?: boolean;
}

/** One dish per row: what it is and costs on top, the controls to change it below. */
function cartLines(cart: Cart, edit: CartEditor | undefined, locked: boolean) {
  return cart.items.map((i) => (
    <li key={i.dish_id} className="py-3 text-sm">
      <div className="flex items-start gap-2">
        <span role="img" aria-label={VEG_LABEL[i.veg_type] ?? i.veg_type} className={`relative mt-1 h-3 w-3 shrink-0 rounded-sm border after:absolute after:inset-[2px] after:rounded-full ${VEG_DOT[i.veg_type] ?? ""}`} />
        <span className="min-w-0 flex-1 break-words">{i.name}</span>
        <span className="shrink-0 tabular-nums">₹{i.line_total}</span>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2 pl-5">
        <span className="text-xs text-stone-500">₹{i.unit_price} each <SpiceLevel level={i.spice_level} /></span>
        {edit
          ? <QtyControls name={i.name} quantity={i.quantity} onChange={(q) => edit.setQty(i.dish_id, q)} disabled={locked} canAdd={cart.restaurant?.is_open !== false} removable />
          : <span className="text-xs text-stone-500">× {i.quantity}</span>}
      </div>
    </li>
  ));
}

export function CartPanel({ cart: saved, error = "", edit, locked = false }: CartProps & { error?: string }) {
  const cart = saved && edit ? withPending(saved, edit.pending) : saved;
  return (
    <aside className="hidden border-l border-line lg:flex lg:flex-col" aria-label="Your cart">
      <div className="px-5 pt-6">
        <h2 className="text-lg font-semibold">Your cart</h2>
        <p className="text-xs text-stone-500">Updates live as Genie works</p>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4">
        {!cart || cart.items.length === 0 ? (
          <p className="text-sm text-stone-600">{!cart && error ? `Couldn't load your cart. ${error}` : "Tell Genie what you feel like eating and it will show up here."}</p>
        ) : (
          <>
            <div className="text-sm font-medium">{cart.restaurant?.name}</div>
            <ul className="mt-1 divide-y divide-line">{cartLines(cart, edit, locked)}</ul>
          </>
        )}
        {edit?.error && <p role="alert" className="mt-2 text-sm text-red-700">{edit.error}</p>}
      </div>
      {cart && cart.items.length > 0 && (
        <div className="mx-5 border-t border-line py-4 text-sm">
          <div className="flex justify-between text-base font-semibold"><span>Total</span><span>₹{cart.total}</span></div>
          {cart.eta_minutes != null && <div className="mt-0.5 text-xs text-stone-500">Arrives in ~{cart.eta_minutes} min</div>}
          {cart.warnings.map((w) => <div key={w} className="mt-2 text-xs text-amber-800">{w}</div>)}
          <p className="mt-2 text-xs text-stone-500">Ask Genie to place it: it will show a preview first.</p>
        </div>
      )}
    </aside>
  );
}

/**
 * The cart on phones, where the side panel doesn't fit: a one-line summary above the
 * message box ("2 items from Chaat Hub 1, ₹686") that opens into the full list.
 */
export function CartBar({ cart: saved, edit, locked = false }: CartProps) {
  const cart = saved && edit ? withPending(saved, edit.pending) : saved;
  if (!cart || cart.items.length === 0) return edit?.error ? <p role="alert" className="border-t border-line px-4 py-2 text-sm text-red-700 lg:hidden">{edit.error}</p> : null;
  return (
    <details className="group border-t border-line bg-white px-4 py-2 text-sm lg:hidden">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
        <span className="truncate">
          <CartIcon size={20} className="mr-2 -mt-0.5" /><span className="font-medium">{cart.item_count} item{cart.item_count === 1 ? "" : "s"}</span>
          <span className="text-stone-500"> from {cart.restaurant?.name}</span>
        </span>
        <span className="shrink-0 font-semibold">
          ₹{cart.total}
          {cart.eta_minutes != null && <span className="font-normal text-stone-500">, ~{cart.eta_minutes} min</span>}
          <ChevronDownIcon size={20} className="ml-1 -mt-0.5 text-stone-500 group-open:rotate-180" />
        </span>
      </summary>
      <ul className="mt-2 max-h-[40dvh] divide-y divide-line overflow-y-auto">{cartLines(cart, edit, locked)}</ul>
      {edit?.error && <p role="alert" className="mt-1 text-sm text-red-700">{edit.error}</p>}
      {cart.warnings.map((w) => <div key={w} className="mt-1 text-xs text-amber-800">{w}</div>)}
    </details>
  );
}
