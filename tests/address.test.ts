// Delivery addresses: required, placed with a map pin, and only where Twiggy delivers.
// The geocoder is stubbed, so these tests never leave the machine.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../server/app.js";
import { createDb, type Db } from "../server/db/client.js";
import { migrateAndSeed } from "../server/db/seed.js";
import { placeAt, searchPlaces, toPlace } from "../server/domain/geo.js";
import { nearestCity } from "../server/domain/cities.js";

let db: Db;
let server: Server;
let base: string;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  db = createDb();
  await migrateAndSeed(db);
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(async () => {
  server.close();
  await db.close();
});
afterEach(() => vi.unstubAllGlobals());

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await realFetch(base + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};
let n = 0;
const PIN = { lat: 12.9719, lng: 77.6412 }; // 100 Feet Road, Indiranagar
const signup = (extra: object) =>
  call("POST", "/auth/signup", { name: "Ravi", phone: "9876543210", email: `addr${n++}@twiggy.test`, password: "test-only-password-1", diet: "veg", allergens: [], city: "Bengaluru", ...extra });

const feature = (lat: number, lng: number, properties: object) => ({ properties, geometry: { coordinates: [lng, lat] } });
const geocoder = (features: unknown[], ok = true) => {
  const f = vi.fn(async (_url: string) => ({ ok, json: async () => ({ features }) }));
  vi.stubGlobal("fetch", f);
  return f;
};

describe("the address is required", () => {
  it.each([["missing", {}], ["empty", { address_line: "  " }], ["too short", { address_line: "4B" }]])("sign-up without one is refused (%s)", async (_n, extra) => {
    const res = await signup(extra);
    expect(res.status).toBe(400);
    expect(res.body.issues.map((i: { path: string }) => i.path)).toContain("address_line");
  });

  it("a profile can't be saved without one, and keeps the old address", async () => {
    const { body } = await signup({ address_line: "Flat 4B, 12th Main, Indiranagar" });
    const res = await call("PUT", "/me", { diet: "veg", allergens: [], city: "Bengaluru" }, body.token);
    expect(res.status).toBe(400);
    expect((await call("GET", "/me", undefined, body.token)).body.user.address.line).toBe("Flat 4B, 12th Main, Indiranagar");
  });

  it("the organisers' eval endpoint still needs no address", async () => {
    const res = await call("POST", "/eval/token", { diet: "veg", allergens: [], city: "Pune", budget: 300 });
    expect(res.status).toBe(201);
    expect((await call("GET", "/me", undefined, res.body.token)).body.user.address.line).toBe("City Centre, Pune");
  });
});

describe("the map pin", () => {
  it("is stored exactly, with the flat kept separately and the area from the map", async () => {
    const res = await signup({ address_line: "Flat 4B, 100 Feet Road, Defence Colony", address_flat: "Flat 4B", locality: "Defence Colony", ...PIN });
    expect(res.status).toBe(201);
    expect(res.body.user.address).toEqual({ line: "Flat 4B, 100 Feet Road, Defence Colony", flat: "Flat 4B", locality: "Defence Colony", ...PIN });
  });

  it("changes the delivery time: a pin further from the restaurant takes longer", async () => {
    const eta = async (pin: object) => {
      const { body } = await signup({ address_line: "Some street, Bengaluru", ...pin });
      return (await call("GET", "/restaurants/R001/menu", undefined, body.token)).body.dishes[0].eta_minutes as number;
    };
    const { rows } = await db.query<{ lat: number; lng: number }>("SELECT lat, lng FROM restaurants WHERE id = 'R001'");
    const { lat, lng } = rows[0]!;
    expect(await eta({ lat: lat + 0.09, lng })).toBeGreaterThan(await eta({ lat, lng }) + 15);
  });

  it.each([
    ["in another city", { lat: 19.0596, lng: 72.8295 }],
    ["in the countryside", { lat: 12.3, lng: 76.6 }],
    ["with only a latitude", { lat: 12.97 }],
  ])("is refused %s", async (_n, pin) => {
    const res = await signup({ address_line: "Some street, Bengaluru", ...pin });
    expect(res.status).toBe(400);
    expect(res.body.issues[0].path).toBe("lat");
  });

  it("knows which city a point is in", () => {
    expect(nearestCity(PIN)).toBe("Bengaluru");
    expect(nearestCity({ lat: 18.5362, lng: 73.894 })).toBe("Pune");
    expect(nearestCity({ lat: 51.5, lng: -0.12 })).toBeNull();
  });
});

describe("address search", () => {
  it("a dropped pin is named by its street, a search result by its own name", () => {
    const shop = feature(12.97186, 77.64136, { name: "Srishti", street: "100 Feet Road(S K Karim Khan Road)", locality: "Indiranagar" });
    expect(toPlace(shop as never, "street")).toMatchObject({ title: "100 Feet Road", line: "100 Feet Road, Indiranagar", area: "Indiranagar", city: "Bengaluru" });
    expect(toPlace(shop as never, "name")).toMatchObject({ title: "Srishti", line: "Srishti, 100 Feet Road, Indiranagar" });
  });

  it("drops results outside the chosen city and duplicates", async () => {
    const a = feature(12.97, 77.64, { name: "Toit", locality: "Indiranagar" });
    geocoder([a, a, feature(19.06, 72.83, { name: "Toit Mumbai" })]);
    expect((await searchPlaces("toit one", "Bengaluru")).map((p) => p.line)).toEqual(["Toit, Indiranagar"]);
  });

  it("falls back to our own area names when the geocoder is down, and tries again next time", async () => {
    const down = geocoder([], false);
    expect(await placeAt(12.9353, 77.6246)).toMatchObject({ line: "Koramangala", city: "Bengaluru" });
    expect(await searchPlaces("anything at all", "Bengaluru")).toEqual([]);
    await placeAt(12.9353, 77.6246);
    expect(down).toHaveBeenCalledTimes(3);
  });

  it("asks once for the same place, and never sends more than the point itself", async () => {
    const f = geocoder([feature(12.978, 77.64, { street: "12th Main", locality: "Indiranagar" })]);
    await placeAt(12.97801, 77.64001);
    await placeAt(12.97802, 77.64002);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toBe("https://photon.komoot.io/reverse?lat=12.9780&lon=77.6400&lang=en");
  });

  it("the endpoints work without a login, check their input, and say null outside the service area", async () => {
    geocoder([]);
    expect((await call("POST", "/geo/reverse", { lat: 51.5, lng: -0.12 })).body).toEqual({ place: null });
    expect((await call("POST", "/geo/search", { query: "ab", city: "Pune" })).status).toBe(400);
    expect((await call("POST", "/geo/reverse", { lat: 999, lng: 0 })).status).toBe(400);
  });
});
