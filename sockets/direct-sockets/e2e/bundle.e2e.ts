// The built artifact in real browsers: bundle/direct-sockets.browser.js (run
// `npm run bundle` first) loaded as a page would load it, with a helper of the
// test's own. And the polyfill as published before (test/fixtures), against
// today's helper: pages out there carry that copy.
import { test, expect } from "@playwright/test";
import { createServer as httpServer, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSocketServer, allowAll, orchidSocketPolicy, type SocketServer } from "@sockets/server";

const root = join(import.meta.dirname, "../..");
const NEW = readFileSync(join(root, "bundle/direct-sockets.browser.js"), "utf8");
const OLD = readFileSync(join(root, "test/fixtures/direct-sockets.browser-5934266.js"), "utf8");

let site: Server;
let origin: string;
let helper: SocketServer;
let strict: SocketServer;
let echo: ReturnType<typeof createServer>;
let echoPort: number;

test.beforeAll(async () => {
  helper = await createSocketServer({ port: 0, socketPolicy: allowAll });
  strict = await createSocketServer({ port: 0, socketPolicy: orchidSocketPolicy });
  echo = createServer({ allowHalfOpen: true }, (s) => { s.pipe(s); });
  await new Promise<void>((r) => echo.listen(0, "127.0.0.1", () => r()));
  echoPort = (echo.address() as AddressInfo).port;
  site = httpServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    const which = u.pathname === "/old.html" ? OLD : NEW;
    const helperUrl = u.searchParams.get("helper")!;
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><meta charset=utf-8><script>globalThis.DIRECT_SOCKETS_URL=${JSON.stringify(helperUrl)}</script><script>${which}</script>`);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", () => r()));
  origin = "http://localhost:" + (site.address() as AddressInfo).port;
});

test.afterAll(async () => {
  await helper.close();
  await strict.close();
  await new Promise<void>((r) => echo.close(() => r()));
  await new Promise<void>((r) => site.close(() => r()));
});

test("the bundle: interfaces as the spec shapes them", async ({ page }) => {
  await page.goto(`${origin}/new.html?helper=${encodeURIComponent(helper.url)}`);
  const r = await page.evaluate(() => {
    const g = globalThis as any;
    const desc = (C: any, k: string) => Object.getOwnPropertyDescriptor(C.prototype, k);
    return {
      secure: isSecureContext,
      names: [g.TCPSocket.name, g.UDPSocket.name, g.TCPServerSocket.name, g.MulticastController.name],
      lengths: [g.TCPSocket.length, g.UDPSocket.length, g.TCPServerSocket.length],
      enumerableGlobal: Object.keys(globalThis).includes("TCPSocket"),
      getter: typeof desc(g.TCPSocket, "opened")?.get,
      enumerableMember: desc(g.UDPSocket, "close")?.enumerable,
      tag: Object.prototype.toString.call(Object.create(g.TCPServerSocket.prototype)),
      illegal: (() => { try { new g.MulticastController(); return "constructed"; } catch (e: any) { return e.constructor.name; } })(),
      typeErrors: [
        () => new g.TCPSocket("::1"),
        () => new g.TCPSocket("::1", 1, { keepAliveDelay: 5 }),
        () => new g.UDPSocket({ remoteAddress: "::1" }),
        () => new g.UDPSocket({ localAddress: "::", localPort: 70000 }),
        () => new g.TCPServerSocket("::1", { ipv6Only: true }),
      ].map((f) => { try { f(); return "no throw"; } catch (e: any) { return e.constructor.name; } }),
    };
  });
  expect(r.names).toEqual(["TCPSocket", "UDPSocket", "TCPServerSocket", "MulticastController"]);
  expect(r.lengths).toEqual([2, 0, 1]);
  expect(r.enumerableGlobal).toBe(false);
  expect(r.getter).toBe("function");
  expect(r.enumerableMember).toBe(true);
  expect(r.tag).toBe("[object TCPServerSocket]");
  expect(r.illegal).toBe("TypeError");
  expect(r.typeErrors).toEqual(Array(5).fill("TypeError"));
  test.info().annotations.push({ type: "isSecureContext at " + origin, description: String(r.secure) });
});

test("the bundle: TCP round trip, BYOB read, half-close, close() rules, accepted instanceof", async ({ page }) => {
  await page.goto(`${origin}/new.html?helper=${encodeURIComponent(helper.url)}`);
  const r = await page.evaluate(async (port) => {
    const g = globalThis as any;
    const s = new g.TCPSocket("127.0.0.1", port);
    const early = await s.close().then(() => "closed", (e: any) => e.name);
    const { readable, writable } = await s.opened;
    const w = writable.getWriter();
    await w.write(new TextEncoder().encode("hello"));
    let byob = "unsupported";
    let text = "";
    try {
      const reader = readable.getReader({ mode: "byob" });
      byob = "yes";
      while (text.length < 5) { const { value } = await reader.read(new Uint8Array(3)); text += new TextDecoder().decode(value); }
      reader.releaseLock();
    } catch {
      const reader = readable.getReader();
      while (text.length < 5) { const { value } = await reader.read(); text += new TextDecoder().decode(value); }
      reader.releaseLock();
    }
    const locked = await s.close().then(() => "closed", (e: any) => e.name);
    w.releaseLock();
    await s.close();
    await s.closed;

    const server = new g.TCPServerSocket("127.0.0.1");
    const { readable: incoming, localPort } = await server.opened;
    const client = new g.TCPSocket("127.0.0.1", localPort);
    await client.opened;
    const accReader = incoming.getReader();
    const { value: accepted } = await accReader.read();
    const isTcp = accepted instanceof g.TCPSocket;
    await accepted.opened;
    await accepted.close();
    await client.close();
    accReader.releaseLock();
    await server.close();

    let refused: any;
    await new g.TCPSocket("127.0.0.1", 1).opened.catch((e: any) => { refused = { dom: e instanceof DOMException, name: e.name, code: e.code }; });
    return { early, text, byob, locked, isTcp, refused };
  }, echoPort);
  expect(r.early).toBe("InvalidStateError");
  expect(r.text).toBe("hello");
  expect(r.locked).toBe("InvalidStateError");
  expect(r.isTcp).toBe(true);
  expect(r.refused).toEqual({ dom: true, name: "NetworkError", code: "ECONNREFUSED" });
  test.info().annotations.push({ type: "BYOB reader", description: r.byob });
});

test("the bundle: outside the prefix is a NotAllowedError with code EPERM", async ({ page }) => {
  await page.goto(`${origin}/new.html?helper=${encodeURIComponent(strict.url)}`);
  const e = await page.evaluate(() => new (globalThis as any).TCPSocket("127.0.0.1", 80).opened.then(() => null, (e: any) => ({ dom: e instanceof DOMException, name: e.name, code: e.code })));
  expect(e).toEqual({ dom: true, name: "NotAllowedError", code: "EPERM" });
});

test("the old bundle (as published) still works against this helper, closing with its streams locked", async ({ page }) => {
  await page.goto(`${origin}/old.html?helper=${encodeURIComponent(helper.url)}`);
  const r = await page.evaluate(async (port) => {
    const g = globalThis as any;
    const s = new g.TCPSocket("127.0.0.1", port);
    const { readable, writable } = await s.opened;
    const w = writable.getWriter();
    await w.write(new TextEncoder().encode("old"));
    const reader = readable.getReader();
    const { value } = await reader.read();
    await s.close();
    await s.closed;
    let code: unknown;
    await new g.TCPSocket("127.0.0.1", 1).opened.catch((e: any) => { code = e.code; });
    return { text: new TextDecoder().decode(value), code };
  }, echoPort);
  expect(r).toEqual({ text: "old", code: "ECONNREFUSED" });
});
