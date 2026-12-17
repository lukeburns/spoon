// Overlay mode against a fake spoon-core daemon. The fake hands every origin the
// address ::1, so that real sockets can bind it here.
import { describe, it, expect } from "vitest";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { createSocket } from "node:dgram";
import WebSocket from "ws";
import { newWebSocketRpcSession, type RpcStub } from "capnweb";
import type { SocketFactory, UDPSocketOpenInfo } from "@sockets/protocol";
import { createSocketServer, allowAll, labelFor, overlaySocketPolicy } from "../src/index.js";
import { track } from "./helpers.js";

interface Call { path: string; body: any }

async function fakeCore(opts: { address?: (label: string) => string; full?: number } = {}) {
  const calls: Call[] = [];
  const sessions: ServerResponse[] = [];
  const contexts = new Set<string>();
  const state: any = { address: "::2", filter: { on: true, open: [] }, contexts: [] };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let text = "";
    req.on("data", (d) => (text += d));
    req.on("end", () => {
      if (req.url === "/api/session") {
        sessions.push(res);
        res.writeHead(200);
        res.write(JSON.stringify({ session: "s" + sessions.length }) + "\n");
        return;
      }
      if (req.url === "/api/state") return res.end(JSON.stringify(state));
      const body = JSON.parse(text || "{}");
      calls.push({ path: req.url!, body });
      if (req.url === "/api/context") {
        if (!contexts.has(body.label) && opts.full !== undefined && contexts.size >= opts.full) {
          res.writeHead(400);
          return res.end(JSON.stringify({ error: "at most " + opts.full + " contexts besides the main one", code: "FULL" }));
        }
        contexts.add(body.label);
        return res.end(JSON.stringify({ label: body.label, address: (opts.address ?? (() => "::1"))(body.label) }));
      }
      if (req.url === "/api/context/release") contexts.delete(body.label);
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  track(server, (s) => { for (const r of sessions) r.destroy(); s.closeAllConnections(); return new Promise<void>((r) => s.close(() => r())); });
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const of = (path: string) => calls.filter((c) => c.path === path).map((c) => c.body);
  return { url, calls, of, sessions, contexts, state };
}

async function helper(core: string, idleMs = 60_000) {
  const server = await createSocketServer({ port: 0, overlay: { core, idleMs }, socketPolicy: allowAll });
  return track(server, (s) => s.close());
}

// What a browser does: a WebSocket with the page's Origin.
function page(url: string, origin?: string): { factory: RpcStub<SocketFactory>; ws: WebSocket } {
  const ws = new WebSocket(url, origin === undefined ? {} : { origin });
  const factory = newWebSocketRpcSession<SocketFactory>(ws as unknown as globalThis.WebSocket);
  track(factory, (f) => f[Symbol.dispose]?.());
  return { factory, ws };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 2000) {
  for (let t = 0; t < ms && !check(); t += 20) await wait(20);
  expect(check()).toBe(true);
}

function echo6(): Promise<number> {
  const s = createTcpServer((c) => c.pipe(c));
  track(s, () => new Promise<void>((r) => s.close(() => r())));
  return new Promise((r) => s.listen(0, "::1", () => r((s.address() as AddressInfo).port)));
}

describe("overlay mode", () => {
  it("refuses a page with no Origin, or an opaque one", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    for (const origin of [undefined, "null"]) {
      const { ws } = page(server.url, origin);
      const code = await new Promise<number>((r) => ws.on("close", (c) => r(c)));
      expect(code).toBe(1008);
    }
    expect(core.calls).toEqual([]);
  });

  it("asks for the origin's address on its first socket, not before; binds every socket to it", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { factory } = page(server.url, "http://localhost:8001");
    await (factory as any).ping();
    expect(core.calls).toEqual([]);
    const port = await echo6();
    const info = await factory.connectTCP("::1", port).getOpened();
    expect(info.localAddress).toBe("::1");
    expect(core.of("/api/context")).toEqual([{ label: expect.stringMatching(/^web:~/), origin: "http://localhost:8001", session: "s1" }]);
    const udp = (await factory.openUDP({ remoteAddress: "::1", remotePort: 9 }).getOpened()) as unknown as UDPSocketOpenInfo;
    expect(udp.localAddress).toBe("::1");
    expect(core.of("/api/context")).toHaveLength(1);
  });

  it("a page asking for :: gets its own address; for any other address, a NetworkError", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { factory } = page(server.url, "http://localhost:8001");
    const s = (await factory.openUDP({ localAddress: "::" }).getOpened()) as unknown as UDPSocketOpenInfo;
    expect(s.localAddress).toBe("::1");
    for (const localAddress of ["127.0.0.1", "2001:2b::5"]) {
      await expect(factory.openUDP({ localAddress }).getOpened()).rejects.toMatchObject({ code: "EADDRNOTAVAIL" });
      await expect(factory.listenTCP(localAddress).getOpened()).rejects.toMatchObject({ code: "EADDRNOTAVAIL" });
    }
  });

  it("listening asks the daemon for nothing: the socket is at the origin's address, which is what opens it", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { factory } = page(server.url, "http://localhost:8001");
    const listener = factory.listenTCP("::");
    const { localAddress } = await listener.getOpened();
    expect(localAddress).toBe("::1");
    const u = await factory.openUDP({ localAddress: "::" }).getOpened();
    expect(u.localAddress).toBe("::1");
    await listener.close();
    expect(core.calls.map((c) => c.path)).toEqual(["/api/context"]);
  });

  it("the page going away closes what it listened on", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { factory, ws } = page(server.url, "http://localhost:8001");
    const u = await factory.openUDP({ localAddress: "::" }).getOpened();
    ws.terminate();
    await wait(100);
    const again = createSocket("udp6");
    await new Promise<void>((resolve, reject) => { again.once("error", reject); again.bind(u.localPort, "::1", () => resolve()); });
    again.close();
  });

  it("a joined group is joined as the origin's address, and left when the page goes", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { factory, ws } = page(server.url, "http://localhost:8001");
    const u = (await factory.openUDP({ localAddress: "::", localPort: 0 }).getOpened()) as unknown as UDPSocketOpenInfo;
    await u.multicastController!.joinGroup("ff15::1234");
    expect(core.of("/api/join")).toEqual([{ group: "ff15::1234", address: "::1", session: "s1" }]);
    await u.multicastController!.joinGroup("ff15::5678");
    const again = await u.multicastController!.joinGroup("ff15::5678").then(() => "joined", (e: any) => e.code);
    expect(again).toBe("EALREADY");
    ws.terminate();
    await until(() => core.of("/api/leave").length === 2);
    expect(core.of("/api/leave").map((x) => x.group).sort()).toEqual(["ff15::1234", "ff15::5678"]);
  });

  it("a source-specific join is refused in overlay mode (EPERM), even by a policy that allows everything, not joined as any-source", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { factory } = page(server.url, "http://localhost:8001");
    const u = (await factory.openUDP({ localAddress: "::" }).getOpened()) as unknown as UDPSocketOpenInfo;
    const e = await u.multicastController!.joinGroup("ff15::1234", { sourceAddress: "2001:20::1" }).then(() => null, (x: any) => x);
    expect(e?.code).toBe("EPERM");
    expect(core.of("/api/join")).toEqual([]);
  });

  it("an origin with no sockets for a while lets go of its address; returning, it asks again", async () => {
    const core = await fakeCore();
    const server = await helper(core.url, 100);
    const { factory } = page(server.url, "http://localhost:8001");
    const s = factory.openUDP({ remoteAddress: "::1", remotePort: 9 });
    await s.getOpened();
    await wait(200);
    expect(core.of("/api/context/release")).toEqual([]); // a socket is open
    await s.close();
    await until(() => core.of("/api/context/release").length === 1);
    expect(core.of("/api/context/release")[0].label).toBe(core.of("/api/context")[0].label);
    await factory.openUDP({ remoteAddress: "::1", remotePort: 9 }).getOpened();
    expect(core.of("/api/context")).toHaveLength(2);
  });

  it("full: idle origins make room; if none is idle, a readable error", async () => {
    const core = await fakeCore({ full: 1 });
    const server = await helper(core.url);
    const a = page(server.url, "http://localhost:8001").factory;
    const b = page(server.url, "http://localhost:8002").factory;
    const s = a.openUDP({ remoteAddress: "::1", remotePort: 9 });
    await s.getOpened();
    const err = await b.openUDP({ remoteAddress: "::1", remotePort: 9 }).getOpened().then(() => null, (e) => e);
    expect(err.code).toBe("EBUSY");
    expect(err.message).toMatch(/too many sites/);
    await s.close();
    await wait(50);
    await b.openUDP({ remoteAddress: "::1", remotePort: 9 }).getOpened();
    expect(core.of("/api/context/release").map((x) => x.label)).toEqual([core.of("/api/context")[0].label]);
  });

  it("the daemon's session ending drops every page connection, saying why", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { factory, ws } = page(server.url, "http://localhost:8001");
    await factory.openUDP({ remoteAddress: "::1", remotePort: 9 }).getOpened();
    const closed = new Promise((r) => ws.on("close", (code) => r(code)));
    core.sessions[0].destroy();
    expect(await closed).toBe(4001);
  });

  it("no daemon: an error with its own code, not a hang", async () => {
    const server = await helper("http://127.0.0.1:9");
    const { factory } = page(server.url, "http://localhost:8001");
    await expect(factory.openUDP({ localAddress: "::" }).getOpened()).rejects.toMatchObject({ code: "NO_DAEMON" });
  });

  it("labels: one for each site and secret, which says neither, in 64 bytes", () => {
    const a = labelFor("https://example.com", "s");
    expect(a).toBe(labelFor("https://example.com", "s"));
    for (const other of [labelFor("https://example.com", "t"), labelFor("https://example.co", "ms")]) expect(other).not.toBe(a);
    expect(a).toMatch(/^web:~[\w-]{43}$/);
  });

  it("the overlay policy: the prefix and ff15 groups; nothing else", () => {
    const p = overlaySocketPolicy;
    const ctx = {};
    expect(p({ type: "connect-tcp", host: "2001:2b::1", port: 80 }, ctx)).toBe(true);
    for (const host of ["127.0.0.1", "::1", "192.168.1.5", "fe80::1", "example.com", "ff15::1"]) {
      expect(p({ type: "connect-tcp", host, port: 80 }, ctx)).toBe(false);
    }
    expect(p({ type: "send-udp", host: "ff15::1234", port: 47474 }, ctx)).toBe(true);
    expect(p({ type: "send-udp", host: "ff02::1", port: 47474 }, ctx)).toBe(false);
    expect(p({ type: "join-group", group: "ff15::1234" }, ctx)).toBe(true);
    expect(p({ type: "join-group", group: "ff05::1234" }, ctx)).toBe(false);
    expect(p({ type: "open-udp", localAddress: "2001:2b::1", remoteAddress: "ff15::1", remotePort: 5 }, ctx)).toBe(true);
    expect(p({ type: "open-udp", localAddress: "::1" }, ctx)).toBe(false);
  });
});

// A page's address is its own until it goes; one it had made for it (generate) comes
// back to it, on its site, for the secret that was given with it.
describe("overlay mode: whose address", () => {
  const labels = (core: Awaited<ReturnType<typeof fakeCore>>) => core.of("/api/context").map((c) => c.label as string);
  const many = () => { const seen: string[] = []; return (label: string) => { if (!seen.includes(label)) seen.push(label); return "2001:2b::" + (seen.indexOf(label) + 1); }; };
  const code = (p: Promise<unknown>) => p.then(() => "open", (e: any) => e.code);
  const SITE = "http://localhost:8001";

  it("two pages of one site, asking for ::, are two addresses; one page is one; all say which site", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    for (const { factory } of [page(server.url, SITE), page(server.url, SITE)]) {
      await factory.openUDP({ localAddress: "::" }).getOpened();
      await factory.listenTCP("::").getOpened();
      await factory.openUDP({ remoteAddress: "::1", remotePort: 9 }).getOpened();
    }
    expect(labels(core)).toHaveLength(2);
    expect(new Set(labels(core)).size).toBe(2);
    for (const c of core.of("/api/context")) { expect(c.origin).toBe(SITE); expect(c.label.startsWith("web:~")).toBe(true); }
  });

  it("a page's temporary address goes when the page does, without waiting to be idle", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { factory, ws } = page(server.url, SITE);
    await factory.openUDP({ localAddress: "::" }).getOpened();
    ws.terminate();
    await until(() => core.of("/api/context/release").length === 1);
    expect(core.of("/api/context/release")[0].label).toBe(labels(core)[0]);
  });

  it("a made address is the same one for its secret, from another page of the site, after the helper restarts", async () => {
    const core = await fakeCore();
    const first = await helper(core.url);
    const { address, secret } = await page(first.url, SITE).factory.generate();
    expect(address).toBe("::1");
    const again = page((await helper(core.url)).url, SITE).factory;
    await again.adopt(address, secret);
    expect((await again.listenTCP(address).getOpened()).localAddress).toBe(address);
    expect(new Set(labels(core)).size).toBe(1);
  });

  it("so is one had from ::, for the secret the page may ask for; not for another page's", async () => {
    const core = await fakeCore({ address: () => "::1" });
    const server = await helper(core.url);
    const first = page(server.url, SITE);
    const { localAddress } = await first.factory.listenTCP("::").getOpened();
    const secret = await first.factory.secretOf(localAddress);
    expect(await page(server.url, SITE).factory.secretOf(localAddress)).toBeNull();
    first.ws.terminate();
    await until(() => core.of("/api/context/release").length === 1);
    const again = page(server.url, SITE).factory;
    await again.adopt(localAddress, secret!);
    expect((await again.listenTCP(localAddress).getOpened()).localAddress).toBe(localAddress);
    expect(new Set(labels(core)).size).toBe(1);
  });

  it("without the secret, with a wrong one, or on another site, it is not available", async () => {
    const core = await fakeCore({ address: many() });
    const server = await helper(core.url);
    const { address, secret } = await page(server.url, SITE).factory.generate();
    const tries: [string, string | null][] = [[SITE, null], [SITE, "x".repeat(22)], ["http://evil.example", secret]];
    for (const [origin, s] of tries) {
      const { factory } = page(server.url, origin);
      if (s) await factory.adopt(address, s);
      expect(await code(factory.listenTCP(address).getOpened() as any)).toBe("EADDRNOTAVAIL");
    }
  });

  it("a page cannot learn where a secret it chose itself leads, by any socket it opens around the try", async () => {
    const core = await fakeCore(); // every label leads to ::1
    const server = await helper(core.url);
    const { factory } = page(server.url, SITE);
    const chosen = labelFor(SITE, "chosen");
    void factory.adopt("2001:2b::5", "chosen");
    const bad = code(factory.listenTCP("2001:2b::5").getOpened() as any);
    const around = [factory.openUDP({ localAddress: "::" }), factory.listenTCP("::"), factory.openUDP({ remoteAddress: "::1", remotePort: 9 })];
    await Promise.all(around.map((s) => (s as any).getOpened()));
    expect(await bad).toBe("EADDRNOTAVAIL");
    // only the try itself asked for it, and it was let go of with no socket there
    expect(labels(core).filter((l) => l !== chosen)).toHaveLength(1);
    expect(core.of("/api/context/release").map((x) => x.label)).toEqual([chosen]);
  });

  it("once a page is at a made address, what it opens without saying comes from there", async () => {
    const core = await fakeCore();
    const server = await helper(core.url);
    const { address, secret } = await page(server.url, SITE).factory.generate();
    const { factory } = page(server.url, SITE);
    void factory.adopt(address, secret);
    await Promise.all([factory.listenTCP(address).getOpened(), factory.openUDP({ remoteAddress: "::1", remotePort: 9 }).getOpened(), factory.openUDP({ localAddress: "::" }).getOpened()]);
    expect(new Set(labels(core)).size).toBe(1);
  });

  it("one site cannot take every address: past its share, an error, and another site still gets one", async () => {
    const core = await fakeCore({ full: 16 });
    const server = await helper(core.url);
    for (let i = 0; i < 8; i++) await page(server.url, SITE).factory.openUDP({ localAddress: "::" }).getOpened();
    expect(await code(page(server.url, SITE).factory.openUDP({ localAddress: "::" }).getOpened() as any)).toBe("EBUSY");
    expect(await code(page(server.url, "http://other.example").factory.openUDP({ localAddress: "::" }).getOpened() as any)).toBe("open");
  });
});

// Traffic to one of this machine's own addresses stays in the kernel: the daemon's
// filter never sees it. So the helper holds a page to what the daemon has opened.
describe("overlay mode: this machine's own addresses", () => {
  const here = async (open: { proto: string; port: number }[]) => {
    const core = await fakeCore();
    core.state.contexts = [{ label: "native", address: "::1", open }];
    const server = await createSocketServer({ port: 0, overlay: { core: core.url, ownAddresses: () => ["::1"] }, socketPolicy: allowAll });
    track(server, (s) => s.close());
    return { core, ...page(server.url, "http://evil.example") };
  };
  const code = (p: Promise<unknown>) => p.then(() => "connected", (e: any) => e.code);

  it("a TCP port nobody opened is refused, however the address is written; an opened one is not", async () => {
    const port = await echo6();
    const { core, factory } = await here([]);
    for (const host of ["::1", "0:0:0:0:0:0:0:1", "0000::0001"]) {
      expect(await code((async () => (await factory.connectTCP(host, port)).getOpened())())).toBe("ECONNREFUSED");
    }
    core.state.contexts[0].open = [{ proto: "udp", port }];
    expect(await code((async () => (await factory.connectTCP("::1", port)).getOpened())())).toBe("ECONNREFUSED");
    core.state.contexts[0].open = [{ proto: "tcp", port }];
    expect(await code((async () => (await factory.connectTCP("::1", port)).getOpened())())).toBe("connected");
    core.state.contexts[0].open = [];
    core.state.contexts[0].listening = [{ proto: "tcp", port }];
    expect(await code((async () => (await factory.connectTCP("::1", port)).getOpened())())).toBe("connected");
  });

  it("a datagram to a port nobody opened goes nowhere, bound or connected; to an opened one it arrives", async () => {
    const heard: string[] = [];
    const s = createSocket("udp6").on("message", (d) => heard.push(String(d)));
    await new Promise<void>((r) => s.bind(0, "::1", () => r()));
    track(s, (x) => { x.close(); });
    const port = s.address().port;
    const { core, factory } = await here([]);
    const say = async (text: string) => {
      for (const [how, options] of [["bound", { localAddress: "::" }], ["connected", { remoteAddress: "::1", remotePort: port }]] as const) {
        const { writable } = await (await factory.openUDP(options)).getOpened() as unknown as UDPSocketOpenInfo;
        const w = writable.getWriter();
        const data = new TextEncoder().encode(text + " " + how);
        await w.write(how === "bound" ? { data, remoteAddress: "::1", remotePort: port } : { data });
      }
      await wait(150);
    };
    await say("closed");
    expect(heard).toEqual([]);
    core.state.contexts[0].open = [{ proto: "udp", port }];
    await wait(600);
    await say("open");
    expect(heard.sort()).toEqual(["open bound", "open connected"]);
  });

  it("a page may answer another page's connected socket, whose port is not opened", async () => {
    const { factory } = await here([]);
    const a = await (await factory.openUDP({ localAddress: "::" })).getOpened() as unknown as UDPSocketOpenInfo;
    // a's own port is opened by the daemon; the fake does not track that
    const b = await (await factory.openUDP({ remoteAddress: "::1", remotePort: a.localPort! })).getOpened() as unknown as UDPSocketOpenInfo;
    const enc = new TextEncoder(); const dec = new TextDecoder();
    await b.writable.getWriter().write({ data: enc.encode("ask") });
    const asked = (await a.readable.getReader().read()).value!;
    await a.writable.getWriter().write({ data: enc.encode("answer"), remoteAddress: asked.remoteAddress, remotePort: asked.remotePort });
    expect(dec.decode((await b.readable.getReader().read()).value!.data)).toBe("answer");
  });
});
