// A new version must reach people who visited before. On Vercel every file has the same
// date, and the page is the same size in every build, so neither can tell versions apart.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import type { Db } from "../server/db/client.js";

const dir = mkdtempSync(join(tmpdir(), "twiggy-web-"));
const page = (hash: string) => `<!doctype html><script src="/assets/index-${hash}.js"></script>`;
/** What a Vercel deploy leaves on disk: new content, same size, same 2018 date. */
const deploy = (hash: string) => {
  rmSync(join(dir, "assets"), { recursive: true, force: true });
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), page(hash));
  writeFileSync(join(dir, "assets", `index-${hash}.js`), `console.log("${hash}")`);
  for (const f of ["index.html", `assets/index-${hash}.js`]) utimesSync(join(dir, f), 1540000000, 1540000000);
};
let server: Server, base = "";
beforeAll(async () => {
  deploy("AAAA");
  server = createApp({} as Db, dir).listen(0); // no route here touches the database
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => deploy("AAAA"));
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});
/** One plain GET. Not fetch(): it adds "Cache-Control: no-cache" to these, which hides the very bug tested here. */
const get = (path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    http.get(base + path, { headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c)).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    }).on("error", reject);
  });
/** A returning browser: asks whether the copy it has is still current. */
const revisit = (path: string, first: { headers: IncomingHttpHeaders }) => get(path, {
  ...(first.headers.etag ? { "if-none-match": first.headers.etag } : {}),
  ...(first.headers["last-modified"] ? { "if-modified-since": first.headers["last-modified"] } : {}),
});

for (const path of ["/", "/index.html", "/g/grp_abc"]) {
  it(`${path}: a returning visitor gets the new version`, async () => {
    const first = await get(path);
    expect(first.body).toBe(page("AAAA"));
    expect((await revisit(path, first)).status).toBe(304); // nothing new: no download
    deploy("BBBB");
    const second = await revisit(path, first);
    expect([second.status, second.body]).toEqual([200, page("BBBB")]);
    expect(first.headers["cache-control"]).toBe("no-cache"); // always ask first
  });
}

it("a browser still holding the old size-and-date tag is freed too", async () => {
  const size = page("AAAA").length.toString(16);
  const old = { headers: { etag: `W/"${size}-1668f272800"`, "last-modified": "Sat, 20 Oct 2018 01:46:40 GMT" } };
  expect((await revisit("/", old)).status).toBe(200);
});

it("scripts are kept for good, and one from an old version is a 404 that isn't kept", async () => {
  const js = await get("/assets/index-AAAA.js");
  expect(js.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(js.headers["content-type"]).toContain("javascript");
  const old = await get("/assets/index-OLD.js");
  expect([old.status, old.headers["cache-control"]]).toEqual([404, "no-store"]);
});
