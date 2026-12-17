/**
 * The helper may be down when a page first uses a socket, or go away later. New
 * sockets try again; old ones fail once, with a code a page can act on.
 */
import { describe, it, expect } from "vitest";
import { createServer as netServer, type AddressInfo } from "node:net";
import { createSocketServer, allowAll } from "@sockets/server";
import { startEcho, directSockets, track } from "./helpers.js";

async function freePort(): Promise<number> {
  const s = netServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
const helperAt = async (port: number) => track(await createSocketServer({ port, socketPolicy: allowAll }), (s) => s.close());

describe("reconnecting", () => {
  it("helper down at first use: NO_HELPER; started later, a new socket works", async () => {
    const port = await freePort();
    const echo = await startEcho();
    const { TCPSocket } = directSockets("ws://127.0.0.1:" + port);
    await expect(new TCPSocket("127.0.0.1", echo).opened).rejects.toMatchObject({ code: "NO_HELPER" });
    await helperAt(port);
    const { localPort } = await new TCPSocket("127.0.0.1", echo).opened;
    expect(localPort).toBeGreaterThan(0);
  });

  it("helper gone: an old socket's closed rejects once with NO_HELPER; a new one, after it is back, works", async () => {
    const port = await freePort();
    const echo = await startEcho();
    const helper = await helperAt(port);
    const { TCPSocket } = directSockets("ws://127.0.0.1:" + port);
    const old = new TCPSocket("127.0.0.1", echo);
    await old.opened;
    await helper.close();
    await expect(old.closed).rejects.toMatchObject({ code: "NO_HELPER" });
    await expect(new TCPSocket("127.0.0.1", echo).opened).rejects.toMatchObject({ code: "NO_HELPER" });
    await helperAt(port);
    await new TCPSocket("127.0.0.1", echo).opened;
  });

  it("a helper error keeps its own code", async () => {
    const port = await freePort();
    await helperAt(port);
    const { TCPSocket } = directSockets("ws://127.0.0.1:" + port);
    const closed = await freePort();
    await expect(new TCPSocket("127.0.0.1", closed).opened).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });
});

describe("the daemon behind the helper goes", () => {
  it("an old socket fails with NO_DAEMON", async () => {
    // A daemon that gives one session and every origin ::1, and can end the session.
    const { createServer } = await import("node:http");
    let session: import("node:http").ServerResponse | undefined;
    const core = createServer((req, res) => {
      if (req.url === "/api/session") { session = res; res.writeHead(200); res.write('{"session":"s"}\n'); return; }
      req.resume();
      req.on("end", () => res.end(req.url === "/api/context" ? '{"address":"::1"}' : '{"address":"::2","filter":{"open":[],"listening":[]},"contexts":[]}'));
    });
    await new Promise<void>((r) => core.listen(0, "127.0.0.1", () => r()));
    track(core, (s) => { session?.destroy(); s.closeAllConnections(); return new Promise<void>((r) => s.close(() => r())); });
    const port = await freePort();
    track(await createSocketServer({ port, socketPolicy: allowAll, overlay: { core: "http://127.0.0.1:" + (core.address() as AddressInfo).port } }), (s) => s.close());
    // What a browser does: the page's Origin on the WebSocket.
    const Plain = globalThis.WebSocket;
    globalThis.WebSocket = class extends Plain { constructor(url: string | URL) { super(url, { headers: { Origin: "http://localhost:8001" } } as any); } } as any;
    track(Plain, (p) => { globalThis.WebSocket = p; });
    const { UDPSocket } = directSockets("ws://127.0.0.1:" + port);
    const old = new UDPSocket({ remoteAddress: "::1", remotePort: 9 });
    await old.opened;
    session!.destroy();
    await expect(old.closed).rejects.toMatchObject({ code: "NO_DAEMON" });
  });
});
