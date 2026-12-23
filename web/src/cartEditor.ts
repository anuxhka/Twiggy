// Changing the cart by hand (the plus, minus and bin beside each dish).
import { useRef, useState } from "react";
import { api, ApiError, type Cart } from "./api.js";

export interface CartEditor {
  /** Quantities tapped but not yet confirmed by the server. */
  pending: Record<string, number>;
  error: string;
  setQty: (dishId: string, quantity: number) => void;
}

/** The cart as it will look once `pending` is saved, so a tap shows at once. */
export function withPending(cart: Cart, pending: Record<string, number>): Cart {
  if (Object.keys(pending).length === 0) return cart;
  const items = cart.items
    .map((i) => {
      const quantity = pending[i.dish_id] ?? i.quantity;
      return { ...i, quantity, line_total: i.unit_price * quantity };
    })
    .filter((i) => i.quantity > 0);
  return {
    ...cart, items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    total: items.reduce((s, i) => s + i.line_total, 0),
  };
}

/**
 * Sends one change at a time and always the newest quantity, so quick taps all count and
 * a slow old reply can't overwrite a newer one.
 */
export function useCartEditor(onCart: (c: Cart) => void): CartEditor {
  const [pending, setPending] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  const wanted = useRef<Record<string, number>>({});
  const sending = useRef(false);

  const setQty = async (dishId: string, quantity: number) => {
    wanted.current[dishId] = quantity;
    setPending({ ...wanted.current });
    setError("");
    if (sending.current) return; // the loop below picks it up
    sending.current = true;
    try {
      for (let id = Object.keys(wanted.current)[0]; id; id = Object.keys(wanted.current)[0]) {
        const want = wanted.current[id]!;
        const cart = await api<Cart>(`/api/cart/items/${encodeURIComponent(id)}`, { method: "PATCH", body: { quantity: want } });
        if (wanted.current[id] === want) delete wanted.current[id];
        onCart(cart);
        setPending({ ...wanted.current });
      }
    } catch (err) {
      wanted.current = {};
      setPending({});
      // 404: it was already taken out elsewhere (Genie, or another tab).
      setError(err instanceof ApiError && err.status === 404 ? "That dish was no longer in your cart." : (err as Error).message);
      api<Cart>("/api/cart").then(onCart).catch(() => {});
    } finally {
      sending.current = false;
    }
  };
  return { pending, error, setQty: (id, q) => void setQty(id, q) };
}
