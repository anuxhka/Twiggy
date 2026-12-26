// Group orders (bonus): start a group, share the link, and everyone adds their own dishes
// from ANY restaurant in the host's city (filtered for their own diet and allergies).
// The host checks out once; each restaurant gets its own order, delivered to the host.
import { useEffect, useRef, useState } from "react";
import { api, ApiError, type Order, type User } from "../api";
import { answersSecondAsk } from "../secondYes";
import { OrderTracker } from "./OrderTracker";
import { ArrowLeftIcon, CheckIcon, CopyIcon, PlusIcon, SearchIcon, SpiceLevel, StarIcon, TrashIcon } from "./Icons";
import { QtyControls } from "./QtyControls";
import { field, iconButton, primary } from "./ui";

interface MemberItem { dish_id: string; name: string; restaurant: { id: string; name: string }; unit_price: number; quantity: number; line_total: number }
interface GroupMember { user_id: string; name: string; items: MemberItem[]; subtotal: number }
interface GroupRestaurant { id: string; name: string; cuisine: string; is_open: boolean; subtotal: number; eta_minutes: number }
interface Group {
  group_id: string; status: string; is_host: boolean; host: { name: string; deliver_to: string; city: string };
  start_restaurant_id: string | null; members: GroupMember[]; restaurants: GroupRestaurant[]; total: number; eta_minutes: number | null;
  orders: Order[]; can_cancel: boolean;
}
interface MenuDish { id: string; name: string; price: number; spice_level: number; veg_type: string; eta_minutes: number }
interface Menu { restaurant: { id: string; name: string; cuisine: string; rating: number }; dishes: MenuDish[]; hidden_for_your_profile: number; accepting_orders: boolean }
interface SearchResult { restaurant: { id: string; name: string; cuisine: string; rating: number }; eta_minutes: number; min_price: number }
interface FoundDish extends MenuDish { restaurant: { id: string; name: string } }
interface Found {
  city: string; matched_by: "dish" | "restaurant" | "nothing"; /** What is missing and why, in plain words. */ message: string | null;
  dishes: FoundDish[]; hidden_for_your_profile: number; closest_dishes: FoundDish[]; restaurants: SearchResult[];
}
interface PreviewPart { id: string; name: string; subtotal: number; eta_minutes: number; items: { dish_id: string; name: string; member: string; quantity: number; line_total: number }[] }
interface GroupPreview { confirmation_id: string; total: number; eta_minutes: number; deliver_to: string; high_value: boolean; restaurants: PreviewPart[] }

const FINAL = ["DELIVERED", "CANCELLED"];
const round = "press grid size-10 lg:size-8 place-items-center rounded-full disabled:opacity-50";

function StartGroup({ onStarted }: { onStarted: (id: string) => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setError("");
    setBusy(true);
    try {
      onStarted((await api<Group>("/api/groups", { body: {} })).group_id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto max-w-xl">
      <h1 className="text-2xl font-semibold tracking-tight">Order together</h1>
      <p className="mt-1 text-sm text-stone-600">
        Start a group order and share the link. Everyone picks what they want from any restaurant near you, and each person's diet and allergies are respected. You check out once, and every restaurant delivers to you.
      </p>
      <button onClick={start} disabled={busy} className={`mt-6 h-11 px-5 ${primary}`}>
        {busy ? "Starting…" : "Start a group order"}
      </button>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    </div>
  );
}

const STATUS_TEXT: Record<string, string> = {
  PLACED: "Placed", ACCEPTED: "Accepted by the restaurant", PREPARING: "Being prepared", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};

/** A read-only view of one restaurant's order for members (only the host can track or cancel it). */
function MemberOrderStatus({ order }: { order: Order }) {
  const live = !FINAL.includes(order.status);
  return (
    <div className="py-4 text-sm" aria-live="polite">
      <div className="flex items-center justify-between">
        <span className="font-medium">{order.restaurant.name}</span>
        <span className="font-medium text-brand-700">{STATUS_TEXT[order.status] ?? order.status}</span>
      </div>
      <div className="mt-0.5 text-xs text-stone-500">
        ₹{order.total}, placed by the host{live ? `. About ${order.minutes_remaining} min left (simulated).` : ""}
      </div>
    </div>
  );
}

/** The modern clipboard needs https and permission; where it is refused, copy a selected text box the old way. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement("textarea");
    box.value = text;
    box.style.cssText = "position:fixed;opacity:0";
    document.body.append(box);
    const focused = document.activeElement as HTMLElement | null;
    box.select();
    const ok = document.execCommand("copy");
    box.remove();
    focused?.focus();
    return ok;
  }
}

const FIRST_DISHES = 10;

/** Search by dish, cuisine or restaurant. A dish can be added straight from the results; a restaurant opens its menu. */
function RestaurantPicker({ groupId, startId, qty, busyDish, onSetQty }: {
  groupId: string; startId: string | null; qty: (dishId: string) => number; busyDish: string | null; onSetQty: (dishId: string, quantity: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [everywhere, setEverywhere] = useState<SearchResult[]>([]);
  const [found, setFound] = useState<Found | null>(null); // null: nothing searched for, so every restaurant is listed
  const [showAll, setShowAll] = useState(false);
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(0); // a slow answer to an earlier search must not replace a newer one

  const search = async (typed: string) => {
    const q = typed.trim();
    const turn = ++latest.current;
    setError("");
    if (!q && everywhere.length) {
      setSearching(false);
      return setFound(null);
    }
    setSearching(true);
    try {
      const res = await api<Found>(`/api/groups/${groupId}/search${q ? `?query=${encodeURIComponent(q)}` : ""}`);
      if (turn !== latest.current) return;
      setShowAll(false);
      if (q) setFound(res);
      else setEverywhere(res.restaurants);
    } catch (err) {
      if (turn === latest.current) setError((err as Error).message);
    } finally {
      if (turn === latest.current) setSearching(false);
    }
  };
  const open = async (restaurantId: string) => {
    setError("");
    try {
      setMenu(await api<Menu>(`/api/groups/${groupId}/menu?restaurant_id=${encodeURIComponent(restaurantId)}`));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  useEffect(() => {
    void search("");
    if (startId) void open(startId);
  }, [groupId]);

  const dishRow = (d: MenuDish, canAdd: boolean, from?: { id: string; name: string }) => (
    <li key={d.id} className="flex items-center justify-between gap-3 py-3 text-sm">
      <div className="min-w-0">
        <div className="truncate text-[15px]">{d.name}</div>
        {from && <button type="button" onClick={() => open(from.id)} aria-label={`See the menu of ${from.name}`} className="block max-w-full truncate py-0.5 text-left text-stone-700 underline-offset-4 hover:underline">{from.name}</button>}
        <div className="text-xs text-stone-500">₹{d.price}, ~{d.eta_minutes} min <SpiceLevel level={d.spice_level} /></div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {qty(d.id) > 0
          ? <QtyControls name={d.name} quantity={qty(d.id)} onChange={(q) => onSetQty(d.id, q)} disabled={busyDish === d.id} canAdd={canAdd} />
          : <button onClick={() => onSetQty(d.id, 1)} disabled={busyDish === d.id || !canAdd} aria-label={`Add one ${d.name}${from ? ` from ${from.name}` : ""}`} className={`${round} bg-brand-600 text-white`}><PlusIcon size={16} /></button>}
      </div>
    </li>
  );

  if (menu)
    return (
      <div className="mt-3">
        <button onClick={() => setMenu(null)} className="flex items-center gap-1.5 text-sm font-medium text-brand-700"><ArrowLeftIcon size={16} /> {found ? "Back to your search" : "All restaurants"}</button>
        <div className="mt-2 flex items-baseline justify-between gap-3">
          <h3 className="text-lg font-semibold">{menu.restaurant.name}</h3>
          <span className="shrink-0 text-xs text-stone-500">{menu.restaurant.cuisine} <StarIcon size={11} className="-mt-0.5 text-amber-500" /> {menu.restaurant.rating}</span>
        </div>
        {menu.hidden_for_your_profile > 0 && <p className="text-xs text-stone-500">{menu.hidden_for_your_profile} dishes hidden because of your diet or allergies.</p>}
        {!menu.accepting_orders && <p className="mt-1 text-xs text-red-700">This restaurant isn't taking orders right now.</p>}
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        <ul className="mt-3 divide-y divide-line border-y border-line">{menu.dishes.map((d) => dishRow(d, menu.accepting_orders))}</ul>
      </div>
    );

  const dishes = found ? (showAll ? found.dishes : found.dishes.slice(0, FIRST_DISHES)) : [];
  const hidden = found?.hidden_for_your_profile ?? 0;
  // A search that found nothing still leads somewhere: the closest dishes, or else every restaurant.
  const restaurants = !found ? everywhere : found.restaurants.length ? found.restaurants : found.dishes.length || found.closest_dishes.length ? [] : everywhere;
  return (
    <div className="mt-3">
      <form onSubmit={(e) => { e.preventDefault(); void search(query); }} className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <SearchIcon size={20} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-500" />
          <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); if (!e.target.value) void search(""); }} placeholder="Dish or restaurant" aria-label="Search for a dish or a restaurant" className={`h-11 ${field} pl-10`} />
        </div>
        <button className="press h-11 rounded-lg bg-stone-800 px-4 text-sm font-medium text-white">Search</button>
      </form>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      <div role="status" className={searching ? "opacity-60" : ""}>
        {found?.message && <p className="mt-4 text-[15px] font-medium">{found.message}</p>}
        {found && found.dishes.length > 0 && <p className="mt-4 text-sm text-stone-600">{found.dishes.length === 1 ? "1 dish" : `${found.dishes.length} dishes`}{hidden > 0 ? `, and ${hidden} more hidden because of your diet or allergies` : ""}</p>}
      </div>
      {dishes.length > 0 && <ul className="mt-2 divide-y divide-line border-y border-line">{dishes.map((d) => dishRow(d, true, d.restaurant))}</ul>}
      {found && found.dishes.length > dishes.length && (
        <button type="button" onClick={() => setShowAll(true)} className="mt-3 text-sm font-medium text-brand-700 underline-offset-4 hover:underline">Show all {found.dishes.length} dishes</button>
      )}
      {found && found.dishes.length === 0 && found.closest_dishes.length > 0 && (
        <>
          <h3 className="mt-5 text-sm text-stone-600">The closest dishes you can get</h3>
          <ul className="mt-2 divide-y divide-line border-y border-line">{found.closest_dishes.map((d) => dishRow(d, true, d.restaurant))}</ul>
        </>
      )}
      {restaurants.length > 0 && (
        <>
          {found && !found.restaurants.length && <h3 className="mt-5 text-sm text-stone-600">Restaurants you can order from</h3>}
          <ul className={`${found && !found.restaurants.length ? "mt-2" : "mt-4"} divide-y divide-line border-y border-line`}>
            {restaurants.map((r) => (
              <li key={r.restaurant.id}>
                <button onClick={() => open(r.restaurant.id)}
                  className="group flex w-full items-center justify-between gap-3 py-3 text-left hover:text-brand-700">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{r.restaurant.name}</span>
                    <span className="text-xs text-stone-500">{r.restaurant.cuisine}, ~{r.eta_minutes} min, from ₹{r.min_price} <StarIcon size={11} className="-mt-0.5 ml-1 text-amber-500" /> {r.restaurant.rating}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function GroupRoom({ groupId, user, onLeave }: { groupId: string; user: User; onLeave: () => void }) {
  const [group, setGroup] = useState<Group | null>(null);
  const [preview, setPreview] = useState<GroupPreview | null>(null);
  const [highValueStep, setHighValueStep] = useState(0);
  const askedAt = useRef(0); // when the "confirm once more" question appeared
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [pollError, setPollError] = useState("");
  const [busyDish, setBusyDish] = useState<string | null>(null);
  const previewRef = useRef<GroupPreview | null>(null);
  previewRef.current = preview;
  const link = `${window.location.origin}/g/${groupId}`;

  const refresh = async () => {
    try {
      const g = await api<Group>(`/api/groups/${groupId}`);
      setGroup(g);
      setPollError("");
      // Someone changed the group after the host's preview: that preview can no longer be placed.
      if (previewRef.current && g.total !== previewRef.current.total) {
        setPreview(null);
        setError("The group order changed after your preview. Preview it again.");
      }
      return g;
    } catch (err) {
      setPollError((err as Error).message);
      // A missing group or a lost login won't fix itself by asking again.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) return "stop" as const;
      return null;
    }
  };

  // Live updates every 3 s while there is something to watch: the group is open, or (for
  // members, who can't use the host's live trackers) some restaurant's order is on the way.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const g = await refresh();
      if (stopped || g === "stop") return;
      const watching = !g || g.status === "OPEN" || (!g.is_host && g.orders.some((o) => !FINAL.includes(o.status)));
      if (watching) timer = setTimeout(tick, 3000);
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [groupId]);

  const mine = group?.members.find((m) => m.user_id === user.id);
  const qty = (dishId: string) => mine?.items.find((i) => i.dish_id === dishId)?.quantity ?? 0;
  /** `memberId`: the host taking out someone else's dish (only removal is allowed). */
  const setQty = async (dishId: string, quantity: number, memberId?: string) => {
    // One change per dish at a time: the quantity sent is absolute, so a quick double tap
    // would otherwise send the same number twice and add one dish instead of two.
    if (busyDish) return;
    setBusyDish(dishId);
    setError("");
    setPreview(null);
    try {
      setGroup(await api<Group>(`/api/groups/${groupId}/items`, { method: "PUT", body: { dish_id: dishId, quantity, ...(memberId ? { member_id: memberId } : {}) } }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyDish(null);
    }
  };
  const doPreview = async () => {
    setError("");
    setHighValueStep(0);
    try {
      setPreview(await api<GroupPreview>(`/api/groups/${groupId}/preview`, { method: "POST" }));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const place = async () => {
    if (!preview || placing) return;
    if (preview.high_value && highValueStep === 0) {
      setHighValueStep(1); // ask a second time above ₹2,000
      askedAt.current = Date.now();
      return;
    }
    if (preview.high_value && !answersSecondAsk(askedAt.current)) return; // the second click of a double-click
    setPlacing(true);
    try {
      setGroup(await api<Group>(`/api/groups/${groupId}/place`, {
        body: { confirmation_id: preview.confirmation_id, ...(preview.high_value ? { acknowledge_total: preview.total } : {}) },
      }));
      setPreview(null);
    } catch (err) {
      setError((err as Error).message);
      await settle("PLACED"); // the reply may have been lost after the orders went in
    } finally {
      setPlacing(false);
    }
  };
  /** After a failed step: if the group is in the state we asked for anyway, it worked. */
  const settle = async (status: string) => {
    const g = await refresh();
    if (g && g !== "stop" && g.status === status) {
      setPreview(null);
      setError("");
    }
  };
  const cancelAll = async () => {
    if (cancelling) return;
    setError("");
    setCancelling(true);
    try {
      setGroup(await api<Group>(`/api/groups/${groupId}/cancel`, { method: "POST" }));
    } catch (err) {
      setError((err as Error).message);
      await settle("CANCELLED");
    } finally {
      setCancelling(false);
    }
  };

  if (!group)
    return (
      <div className="mx-auto max-w-2xl text-stone-500">
        <p>{error || pollError || "Loading group…"}</p>
        {(error || pollError) && <button onClick={onLeave} className="mt-2 text-sm underline">Start a new group order</button>}
      </div>
    );
  const open = group.status === "OPEN";
  const placedOrCancelled = group.orders.length > 0;
  const copy = async () => {
    const ok = await copyText(link);
    setCopied(ok);
    setError(ok ? "" : "Couldn't copy. Right-click or press and hold the link to copy it.");
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
      <section className="min-w-0">
        <button onClick={onLeave} className="mb-3 flex items-center gap-1.5 text-sm text-stone-500 hover:text-stone-800"><ArrowLeftIcon size={16} /> Start a different group order</button>
        <h1 className="text-2xl font-semibold tracking-tight">Group order</h1>
        <p className="break-words text-sm text-stone-600">Hosted by {group.host.name}. Add dishes from any restaurant in {group.host.city}; everything goes to {group.host.deliver_to}.</p>
        {open && (
          <div className="mt-4 flex h-11 max-w-xl items-center rounded-lg border border-control bg-white text-sm text-link">
            <a href={link} className="min-w-0 flex-1 truncate pb-1.5 pl-3 pt-2.5 font-typewriter underline-offset-4 hover:underline sm:text-base">{link.replace(/^https?:\/\//, "")}</a>
            <button type="button" onClick={copy} className="flex h-full shrink-0 items-center gap-1.5 px-3 font-medium underline-offset-4 hover:underline">
              {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />} Copy link
            </button>
            <span role="status" className="sr-only">{copied ? "Link copied" : ""}</span>
          </div>
        )}
        {(error || pollError) && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error || pollError}</p>}
        {open && (
          <>
            <h2 className="mt-7 text-lg font-semibold">Add your dishes</h2>
            <p className="text-xs text-stone-500">Pick from any restaurant. Each one cooks and delivers its part of the order.</p>
            <RestaurantPicker groupId={groupId} startId={group.start_restaurant_id} qty={qty} busyDish={busyDish} onSetQty={setQty} />
          </>
        )}
        {placedOrCancelled && (
          <div className="mt-4">
            <h2 className="font-medium">{group.status === "CANCELLED" ? "Cancelled" : `${group.orders.length} restaurant${group.orders.length > 1 ? "s" : ""} on it`}</h2>
            <div className="mt-2 divide-y divide-line border-t border-line">{group.orders.map((o) => (group.is_host ? <div key={o.order_id} className="py-5"><OrderTracker plain initial={o} /></div> : <MemberOrderStatus key={o.order_id} order={o} />))}</div>
            {group.can_cancel && (
              <button onClick={cancelAll} disabled={cancelling} className="mt-3 text-sm text-red-700 underline disabled:opacity-50">
                {cancelling ? "Cancelling…" : "Cancel the whole group order"}
              </button>
            )}
          </div>
        )}
      </section>

      <aside className="h-fit border-t border-line pt-6 text-sm lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
        <h2 className="text-lg font-semibold">Who's having what</h2>
        <ul className="mt-2 space-y-3">
          {group.members.map((m) => (
            <li key={m.user_id}>
              <div className="flex justify-between gap-3 font-medium"><span className="min-w-0 break-words">{m.name}{m.user_id === user.id ? " (you)" : ""}</span><span className="shrink-0">₹{m.subtotal}</span></div>
              {m.items.length === 0 ? <div className="text-xs text-stone-500">Nothing yet</div> : m.items.map((i) => m.user_id === user.id && open ? (
                <div key={i.dish_id} className="py-1.5">
                  <div className="flex justify-between gap-3"><span className="min-w-0 break-words">{i.name}</span><span className="shrink-0 tabular-nums">₹{i.line_total}</span></div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-xs text-stone-500">from {i.restaurant.name}</span>
                    <QtyControls name={i.name} quantity={i.quantity} onChange={(q) => setQty(i.dish_id, q)} disabled={busyDish !== null || placing} removable />
                  </div>
                </div>
              ) : (
                <div key={i.dish_id} className="flex items-center justify-between gap-3 text-xs text-stone-600">
                  <span className="min-w-0 truncate">{i.quantity} × {i.name} <span className="text-stone-500">from {i.restaurant.name}</span></span>
                  <span className="flex shrink-0 items-center gap-1">
                    ₹{i.line_total}
                    {/* The host can take a friend's dish out: one the friend can no longer have would block checkout. */}
                    {group.is_host && open && (
                      <button type="button" onClick={() => setQty(i.dish_id, 0, m.user_id)} disabled={busyDish !== null || placing}
                        className={`${iconButton} !text-stone-500 hover:!text-red-700 lg:size-8`} aria-label={`Remove ${m.name}'s ${i.name}`} title="Remove"><TrashIcon size={18} /></button>
                    )}
                  </span>
                </div>
              ))}
            </li>
          ))}
        </ul>
        {group.restaurants.length > 1 && (
          <div className="mt-3 border-t border-line pt-2">
            <div className="text-xs font-medium text-stone-700">From {group.restaurants.length} restaurants</div>
            {group.restaurants.map((r) => (
              <div key={r.id} className="flex justify-between gap-3 text-xs text-stone-600"><span className="truncate">{r.name}, ~{r.eta_minutes} min</span><span>₹{r.subtotal}</span></div>
            ))}
          </div>
        )}
        <div className="mt-3 flex justify-between border-t border-line pt-2 font-semibold"><span>Total</span><span>₹{group.total}</span></div>
        {open && group.eta_minutes != null && <div className="text-xs text-stone-500">Everything arrives in ~{group.eta_minutes} min</div>}

        {group.is_host && open && !preview && (
          <button onClick={doPreview} disabled={group.total === 0} className={`mt-4 h-11 w-full ${primary}`}>Preview order</button>
        )}
        {!group.is_host && open && <p className="mt-3 break-words text-xs text-stone-500">{group.host.name} will place the order.</p>}
        {preview && (
          <div className="bill mt-3">
            <div className="text-base font-semibold">Place this order for ₹{preview.total}?</div>
            <ul className="mt-3 space-y-1.5">
              {preview.restaurants.map((p) => (
                <li key={p.id} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate">{p.name}, {p.items.reduce((s, i) => s + i.quantity, 0)} item{p.items.reduce((s, i) => s + i.quantity, 0) === 1 ? "" : "s"}, ~{p.eta_minutes} min</span>
                  <span className="shrink-0">₹{p.subtotal}</span>
                </li>
              ))}
            </ul>
            <div className="mt-3 text-stone-600">Everything reaches {preview.deliver_to} in ~{preview.eta_minutes} min</div>
            {highValueStep === 1 && <div className="mt-2 rounded bg-amber-100 px-2 py-1 text-xs text-amber-900">This is above ₹2,000. Please confirm ₹{preview.total} once more.</div>}
            <div className="mt-4 flex gap-2">
              <button onClick={place} disabled={placing} className="rounded-lg bg-brand-600 px-3 py-1.5 font-medium text-white disabled:opacity-50">{placing ? "Placing…" : highValueStep === 1 ? `Yes, ₹${preview.total}` : "Yes, place it"}</button>
              <button onClick={() => setPreview(null)} className="rounded-lg border border-control bg-white px-3 py-1.5">No</button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

export function GroupScreen({ user, groupId, onGroup }: { user: User; groupId: string | null; onGroup: (id: string | null) => void }) {
  return (
    <div className="h-full overflow-y-auto px-4 py-6">
      {groupId ? <GroupRoom key={groupId} groupId={groupId} user={user} onLeave={() => onGroup(null)} /> : <StartGroup onStarted={onGroup} />}
    </div>
  );
}
