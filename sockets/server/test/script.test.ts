import { afterEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSocketServer, type SocketServer } from "../src/index.js";

let server: SocketServer;
afterEach(() => server.close());
const at = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${server.port}${path}`, init);

it("gives out its script for pages, and nothing else", async () => {
  const script = join(mkdtempSync(join(tmpdir(), "script-")), "a.js");
  writeFileSync(script, "globalThis.x = '“'");
  server = await createSocketServer({ port: 0, script });
  const r = await at("/direct-sockets.js");
  expect([r.status, r.headers.get("content-type"), await r.text()]).toEqual([200, "text/javascript; charset=utf-8", "globalThis.x = '“'"]);
  expect((await at("/direct-sockets.js", { method: "POST" })).status).toBe(404);
  for (const path of ["/a.js", "/../a.js"]) expect((await at(path)).status).toBe(404);
});

it("has none when run without one", async () => {
  server = await createSocketServer({ port: 0, script: "/nowhere.js" });
  expect((await at("/direct-sockets.js")).status).toBe(404);
});

it("gives out a folder of pages, and no file it did not find there", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pages-"));
  const pages = join(dir, "pages");
  mkdirSync(join(pages, "find"), { recursive: true });
  writeFileSync(join(pages, "index.html"), "hello"); writeFileSync(join(pages, "find/index.html"), "find"); writeFileSync(join(pages, "find/page.js"), "1");
  writeFileSync(join(pages, "notes.txt"), "no"); writeFileSync(join(dir, "secret.html"), "no");
  server = await createSocketServer({ port: 0, pages: pages });
  const got = async (path: string) => { const r = await at(path); return [r.status, await r.text()]; };
  expect(await got("/")).toEqual([200, "hello"]);
  expect(await got("/find/?word=x")).toEqual([200, "find"]);
  expect(await got("/find/page.js")).toEqual([200, "1"]);
  for (const path of ["/notes.txt", "/%2e%2e/secret.html", "/..%2fsecret.html", "/find", "/secret.html"]) expect((await got(path))[0]).toBe(404);
  expect((await at("/", { method: "POST" })).status).toBe(404);
});
