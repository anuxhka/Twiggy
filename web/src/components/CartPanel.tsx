import type { Cart } from "../api";

const VEG_DOT: Record<string, string> = { veg: "border-green-600 after:bg-green-600", egg: "border-amber-500 after:bg-amber-500", nonveg: "border-red-600 after:bg-red-600" };

export function CartPanel({ cart }: { cart: Cart | null }) {
  return (
    <aside className="hidden border-l border-stone-200 bg-white lg:flex lg:flex-col" aria-label="Your cart">
      <div className="border-b border-stone-200 px-4 py-3">
        <h2 className="font-semibold">Your cart</h2>
        <p className="text-xs text-stone-500">Updates live as Genie works</p>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3">
        {!cart || cart.items.length === 0 ? (
          <p className="mt-8 text-center text-sm text-stone-500">Empty for now.</p>
        ) : (
          <>
            <div className="text-sm font-medium">{cart.restaurant?.name}</div>
            <ul className="mt-2 divide-y divide-stone-100">
              {cart.items.map((i) => (
                <li key={i.dish_id} className="flex items-start gap-2 py-2 text-sm">
                  <span aria-label={i.veg_type} className={`relative mt-1 h-3 w-3 shrink-0 rounded-sm border after:absolute after:inset-[2px] after:rounded-full ${VEG_DOT[i.veg_type] ?? ""}`} />
                  <div className="flex-1">
                    <div>{i.name}</div>
                    <div className="text-xs text-stone-500">₹{i.unit_price} · spice {"🌶".repeat(i.spice_level) || "none"}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-stone-500">× {i.quantity}</div>
                    <div>₹{i.line_total}</div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {cart && cart.items.length > 0 && (
        <div className="border-t border-stone-200 px-4 py-3 text-sm">
          <div className="flex justify-between font-semibold"><span>Total</span><span>₹{cart.total}</span></div>
          {cart.eta_minutes != null && <div className="mt-0.5 text-xs text-stone-500">Arrives in ~{cart.eta_minutes} min</div>}
          {cart.warnings.map((w) => <div key={w} className="mt-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">{w}</div>)}
          <p className="mt-2 text-xs text-stone-500">Ask Genie to place it: it will show a preview first.</p>
        </div>
      )}
    </aside>
  );
}
