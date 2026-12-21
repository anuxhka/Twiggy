// REST routes for the Commerce API. Thin: parse input, call the domain layer.
import { Router } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { getMenu, searchRestaurants } from "../domain/catalog.js";
import { addToCart, clearCart, updateCartItem, viewCart } from "../domain/cart.js";
import { requireUser } from "./auth.js";

const bool = z.preprocess((v) => (v === "true" || v === "1" ? true : v === "false" || v === "0" ? false : v), z.boolean());
const searchQuery = z.object({
  query: z.string().max(100).optional(),
  cuisine: z.string().max(40).optional(),
  veg_only: bool.optional(),
  max_price: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  include_closed: bool.optional(),
  sort: z.enum(["relevance", "rating", "eta", "price"]).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

export function commerceRouter(db: Db): Router {
  const r = Router();
  r.use(requireUser(db));

  r.get("/restaurants", async (req, res) => {
    res.json(await searchRestaurants(db, req.user!, searchQuery.parse(req.query)));
  });
  r.get("/restaurants/:id/menu", async (req, res) => {
    res.json(await getMenu(db, req.user!, req.params.id!, req.query.include_unsafe === "true"));
  });

  r.get("/cart", async (req, res) => {
    res.json(await viewCart(db, req.user!));
  });
  r.post("/cart/items", async (req, res) => {
    const body = z.object({ dish_id: z.string(), quantity: z.number().int().optional(), replace_cart: z.boolean().optional() }).parse(req.body);
    res.json(await addToCart(db, req.user!, body));
  });
  r.patch("/cart/items/:dishId", async (req, res) => {
    const { quantity } = z.object({ quantity: z.number().int() }).parse(req.body);
    res.json(await updateCartItem(db, req.user!, { dish_id: req.params.dishId!, quantity }));
  });
  r.delete("/cart", async (req, res) => {
    res.json(await clearCart(db, req.user!));
  });

  return r;
}
