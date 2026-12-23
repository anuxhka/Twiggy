// REST routes for the Commerce API. Thin: parse input, call the domain layer.
import { Router } from "express";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { getMenu, searchRestaurants } from "../domain/catalog.js";
import { addToCart, clearCart, updateCartItem, viewCart } from "../domain/cart.js";
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from "../domain/orders.js";
import { cancelGroupOrder, createGroup, groupMenu, groupRestaurants, placeGroupOrder, previewGroupOrder, setGroupItem, viewGroup } from "../domain/groups.js";
import { suggestionsFor } from "../domain/suggestions.js";
import { requireUser } from "./auth.js";

const bool = z.preprocess((v) => (v === "true" || v === "1" ? true : v === "false" || v === "0" ? false : v), z.boolean());
const searchQuery = z.object({
  query: z.string().max(100).optional(),
  cuisine: z.string().max(40).optional(),
  veg_only: bool.optional(),
  max_price: z.coerce.number().int().positive().max(100000).optional(),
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

  // Start-screen suggestions from time of day + weather (bonus).
  r.get("/suggestions", async (req, res) => {
    res.json(await suggestionsFor(db, req.user!));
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

  r.post("/orders/preview", async (req, res) => {
    res.json(await previewOrder(db, req.user!));
  });
  r.post("/orders", async (req, res) => {
    const body = z.object({ confirmation_id: z.string(), acknowledge_total: z.number().int().optional() }).parse(req.body);
    res.status(201).json(await placeOrder(db, req.user!, body));
  });
  r.get("/orders", async (req, res) => {
    res.json({ orders: await listOrders(db, req.user!) });
  });
  r.get("/orders/:id", async (req, res) => {
    res.json(await trackOrder(db, req.user!, req.params.id));
  });
  r.post("/orders/:id/cancel", async (req, res) => {
    res.json(await cancelOrder(db, req.user!, req.params.id!));
  });

  // Group orders (bonus): host creates, shares /g/<id>, friends add dishes from any
  // restaurant in the host's city, host checks out (one order per restaurant).
  r.post("/groups", async (req, res) => {
    const { restaurant_id } = z.object({ restaurant_id: z.string().max(20).optional() }).parse(req.body ?? {});
    res.status(201).json(await createGroup(db, req.user!, restaurant_id));
  });
  r.get("/groups/:id", async (req, res) => {
    res.json(await viewGroup(db, req.user!, req.params.id!));
  });
  r.get("/groups/:id/restaurants", async (req, res) => {
    const { query } = z.object({ query: z.string().max(100).optional() }).parse(req.query);
    res.json(await groupRestaurants(db, req.user!, req.params.id!, query));
  });
  r.get("/groups/:id/menu", async (req, res) => {
    const { restaurant_id } = z.object({ restaurant_id: z.string().min(1).max(20) }).parse(req.query);
    res.json(await groupMenu(db, req.user!, req.params.id!, restaurant_id));
  });
  r.put("/groups/:id/items", async (req, res) => {
    const body = z.object({ dish_id: z.string(), quantity: z.number().int(), member_id: z.string().max(80).optional() }).parse(req.body);
    res.json(await setGroupItem(db, req.user!, req.params.id!, body));
  });
  r.post("/groups/:id/preview", async (req, res) => {
    res.json(await previewGroupOrder(db, req.user!, req.params.id!));
  });
  r.post("/groups/:id/place", async (req, res) => {
    const body = z.object({ confirmation_id: z.string(), acknowledge_total: z.number().int().optional() }).parse(req.body);
    res.status(201).json(await placeGroupOrder(db, req.user!, req.params.id!, body));
  });
  r.post("/groups/:id/cancel", async (req, res) => {
    res.json(await cancelGroupOrder(db, req.user!, req.params.id!));
  });

  // Live tracking (G3): Server-Sent Events. The client reads this with fetch()
  // so it can send the Authorization header (EventSource cannot). We push a
  // "status" event whenever the status changes and close on a final state or
  // after ~4 minutes (the client simply reconnects).
  r.get("/orders/:id/events", async (req, res) => {
    const user = req.user!;
    let last = await trackOrder(db, user, req.params.id);
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    res.flushHeaders();
    const send = (data: unknown) => res.write(`event: status\ndata: ${JSON.stringify(data)}\n\n`);
    send(last);
    const started = Date.now();
    let closed = false;
    req.on("close", () => (closed = true));
    while (!closed && !["DELIVERED", "CANCELLED"].includes(last.status) && Date.now() - started < 240_000) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const next = await trackOrder(db, user, last.order_id);
      if (next.status !== last.status) send(next);
      else res.write(": keep-alive\n\n");
      last = next;
    }
    res.end();
  });

  return r;
}
