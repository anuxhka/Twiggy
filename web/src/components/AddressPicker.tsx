// The map address picker: move the map under the pin, search a place, or use your current
// location, then add the flat number. Loaded only when opened, because Leaflet is large.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { api, type Meta, type Place } from "../api";
import type { ProfileDraft } from "./ProfileFields";
import { LocateIcon, MapPinIcon, SearchIcon, SpinnerIcon, XIcon } from "./Icons";
import { Select, field, iconButton, input, label, primary } from "./ui";

export type PickedAddress = Pick<ProfileDraft, "city" | "locality" | "address_line" | "address_flat" | "lat" | "lng">;
type Spot = { state: "looking" } | { state: "found"; city: string; area: string } | { state: "outside" } | { state: "failed" };

/** "Flat 4B, 12th Main, Indiranagar" minus "Flat 4B" -> the street part. */
export function streetPart(line: string, flat: string): string {
  return flat && line.startsWith(`${flat}, `) ? line.slice(flat.length + 2) : line;
}

export default function AddressPicker({ meta, draft, onSave, onClose }: { meta: Meta; draft: ProfileDraft; onSave: (a: PickedAddress) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const cities = Object.keys(meta.cities);
  const known = draft.address_line !== "" && draft.lat != null && draft.lng != null;

  const [spot, setSpot] = useState<Spot>(known ? { state: "found", city: draft.city, area: draft.locality } : { state: "looking" });
  const [flat, setFlat] = useState(draft.address_flat ?? "");
  const [street, setStreet] = useState(streetPart(draft.address_line, draft.address_flat ?? ""));
  const [moving, setMoving] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[] | "failed" | null>(null);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const [city, setCity] = useState(draft.city);

  // Set before moving the map ourselves to a place we already know, so it isn't looked up again.
  const arriveAt = useRef<Place | "keep" | null>(known ? "keep" : null);
  // Only the newest lookup may write: an older, slower answer belongs to a pin that has moved on.
  const lookup = useRef(0);

  const show = (p: Place) => {
    setSpot({ state: "found", city: p.city, area: p.area });
    setStreet(p.line);
    setCity(p.city);
  };
  const goTo = (lat: number, lng: number, zoom = 17) => map.current?.setView([lat, lng], zoom, { animate: false });

  // Layout effect: closing before the element is removed lets the browser return focus to the button.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  useEffect(() => {
    const centre = meta.cities[draft.city]![0]!;
    const start: [number, number] = known ? [draft.lat!, draft.lng!] : [centre.lat, centre.lng];
    const m = L.map(mapEl.current!, { zoomControl: false, inertiaMaxSpeed: 1000 }); // a hard flick moves a few streets, not across the city
    map.current = m;
    L.control.zoom({ position: "topright" }).addTo(m);
    m.attributionControl.setPrefix(false);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, minZoom: 10, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
    }).addTo(m);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let resizing = false;
    m.on("movestart", () => { setMoving(true); clearTimeout(timer); });
    m.on("moveend", () => {
      if (resizing) return;
      setMoving(false);
      setError("");
      const id = ++lookup.current;
      clearTimeout(timer);
      const target = arriveAt.current;
      arriveAt.current = null;
      if (target === "keep") return;
      if (target) return show(target);
      setSpot({ state: "looking" });
      const { lat, lng } = m.getCenter();
      timer = setTimeout(() => {
        api<{ place: Place | null }>("/api/geo/reverse", { body: { lat, lng } })
          .then(({ place }) => { if (id === lookup.current) place ? show(place) : setSpot({ state: "outside" }); })
          .catch(() => { if (id === lookup.current) setSpot({ state: "failed" }); });
      }, 350);
    });
    m.setView(start, known ? 17 : 14, { animate: false });
    // The map can change size (phone keyboard, rotation, a longer message below it) and Leaflet
    // needs to be told. It reports that as a move, but the pin is still on the same spot: looking
    // it up again would change the message, which resizes the map, and so on forever.
    const resize = new ResizeObserver(() => {
      resizing = true;
      m.invalidateSize({ pan: false });
      resizing = false;
    });
    resize.observe(mapEl.current!);
    return () => {
      lookup.current++;
      clearTimeout(timer);
      resize.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  // Search as you type, half a second after the last key.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) return setResults(null);
    let live = true;
    const timer = setTimeout(() => {
      api<{ places: Place[] }>("/api/geo/search", { body: { query: q, city } })
        .then((r) => live && setResults(r.places))
        .catch(() => live && setResults("failed"));
    }, 500);
    return () => { live = false; clearTimeout(timer); };
  }, [query, city]);

  const choose = (p: Place) => {
    arriveAt.current = p;
    setQuery("");
    setResults(null);
    goTo(p.lat, p.lng);
  };

  const locate = () => {
    if (!navigator.geolocation) return setError("This browser can't share your location. Search or move the map instead.");
    setLocating(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      (pos) => { setLocating(false); goTo(pos.coords.latitude, pos.coords.longitude); },
      (err) => {
        setLocating(false);
        setError(err.code === err.PERMISSION_DENIED ? "Location is blocked for this site. Search or move the map instead." : "Couldn't find your location. Search or move the map instead.");
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // React bubbles this to the sign-up/profile form around the portal
    const centre = map.current?.getCenter();
    if (!centre || !(spot.state === "found" || spot.state === "failed")) return;
    const found = spot.state === "found" ? spot : { city, area: "" };
    onSave({
      city: found.city, locality: found.area, address_flat: flat.trim(), address_line: `${flat.trim()}, ${street.trim()}`,
      lat: Number(centre.lat.toFixed(6)), lng: Number(centre.lng.toFixed(6)),
    });
  };

  return createPortal(
    <dialog ref={dialog} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-labelledby="address-title"
      className="m-0 h-dvh max-h-none w-full max-w-none flex-col bg-stone-50 text-stone-900 dark:bg-white backdrop:bg-black/60 open:flex sm:m-auto sm:h-[min(44rem,92dvh)] sm:max-w-xl sm:overflow-hidden sm:rounded-2xl">
      <div className="flex items-center justify-between py-2 pl-4 pr-2">
        <h2 id="address-title" className="text-lg font-semibold">Where should we deliver?</h2>
        <button type="button" onClick={onClose} aria-label="Close" className={iconButton}><XIcon size={20} /></button>
      </div>

      <div className="relative z-10 flex gap-2 px-4 pb-3">
        <Select aria-label="City" value={city} className="w-36 shrink-0"
          onChange={(e) => { setCity(e.target.value); const c = meta.cities[e.target.value]![0]!; goTo(c.lat, c.lng, 14); }}>
          {cities.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <div className="relative min-w-0 flex-1">
          <SearchIcon size={20} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-500" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} autoComplete="off"
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (Array.isArray(results) && results[0]) choose(results[0]); } }}
            aria-label="Search for a street, building or landmark" placeholder="Street or landmark" className={`h-11 ${field} pl-10`} />
          {results === "failed" && <p role="status" className="absolute inset-x-0 top-full z-[1100] mt-1 rounded-lg bg-raised px-3 py-2 text-sm text-stone-600 shadow-xl shadow-black/25 dark:shadow-none dark:ring-1 dark:ring-line">Search isn't working right now. Move the map to your street instead.</p>}
          {Array.isArray(results) && (
            <ul className="absolute inset-x-0 top-full z-[1100] mt-1 max-h-72 overflow-y-auto rounded-lg bg-raised py-1 shadow-xl shadow-black/25 dark:shadow-none dark:ring-1 dark:ring-line" aria-label="Places found">
              {results.map((p) => (
                <li key={p.line}>
                  <button type="button" onClick={() => choose(p)} className="block w-full px-3 py-2 text-left hover:bg-stone-100">
                    <span className="block truncate text-[15px]">{p.title}</span>
                    <span className="block truncate text-xs text-stone-500">{p.line}</span>
                  </button>
                </li>
              ))}
              {results.length === 0 && <li className="px-3 py-2 text-sm text-stone-600">Nothing found in {city}. Try a nearby landmark, or move the map.</li>}
            </ul>
          )}
        </div>
      </div>

      <div className="relative min-h-40 flex-1">
        <div ref={mapEl} className="address-map absolute inset-0 z-0" role="application" aria-label="Map. Move it with the arrow keys to place the pin." />
        {/* The pin stays in the middle and the map moves under it, so its tip is always the exact spot. */}
        <div aria-hidden className={`map-pin pointer-events-none absolute left-1/2 top-1/2 ${moving ? "map-pin-lifted" : ""}`}>
          <svg width="36" height="46" viewBox="0 0 36 46"><path d="M18 45S3 29.5 3 17.5a15 15 0 0 1 30 0C33 29.5 18 45 18 45Z" fill="#c2410c" stroke="#fff3db" strokeWidth="2.5" /><circle cx="18" cy="17.5" r="5.5" fill="#fff3db" /></svg>
        </div>
        <button type="button" onClick={locate} disabled={locating}
          className="press absolute bottom-7 left-1/2 flex h-10 -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-raised px-4 text-sm font-medium text-stone-800 shadow-lg shadow-black/25 dark:shadow-none hover:bg-stone-100">
          {locating ? <SpinnerIcon size={20} className="animate-spin motion-reduce:animate-none" /> : <LocateIcon size={20} />}
          {locating ? "Finding you…" : "Use my current location"}
        </button>
      </div>

      <form onSubmit={save} className="space-y-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
        <p className="flex min-h-6 items-center gap-2 text-[15px]" role="status">
          <MapPinIcon size={20} className="text-brand-700" />
          {spot.state === "looking" ? <span className="text-stone-500">Finding this spot…</span>
            : spot.state === "outside" ? <span className="text-red-700">Twiggy doesn't deliver here yet. Pick a spot in {cities.slice(0, -1).join(", ")} or {cities.at(-1)}.</span>
            : spot.state === "failed" ? <span>We couldn't name this street, so please type it below.</span>
            : <span className="min-w-0 truncate font-medium">{spot.area}, {spot.city}</span>}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>Flat, house no., building
            <input className={input} required autoComplete="address-line1" maxLength={80} value={flat} onChange={(e) => setFlat(e.target.value)} />
          </label>
          <label className={label}>Street and area
            <input className={input} required autoComplete="address-line2" minLength={3} maxLength={115} value={street} onChange={(e) => setStreet(e.target.value)} />
          </label>
        </div>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button disabled={moving || spot.state === "looking" || spot.state === "outside"} className={`h-11 w-full ${primary}`}>Deliver here</button>
      </form>
    </dialog>,
    document.body,
  );
}
