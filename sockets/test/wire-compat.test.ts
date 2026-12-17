/**
 * Pages already out there carry their own copy of the polyfill (the published
 * Fantasary does). The helper must keep working for them: this drives the
 * polyfill as it was built at commit 5934266 (test/fixtures/polyfill-5934266.mjs,
 * the same sources as test/fixtures/direct-sockets.browser-5934266.js) against
 * the helper as it is now. Whatever the new polyfill does stricter, the helper
 * stays lenient: an old page closes with its streams locked, and that must still
 * close the socket.
 */
import { describe, it, expect } from "vitest";
import { createServer, connect, type AddressInfo } from "node:net";
import { createSocketServer, allowAll, orchidSocketPolicy } from "@sockets/server";
import { track, startEcho, startUdpEcho } from "../direct-sockets/test/helpers.js";
// @ts-expect-error: a built bundle, untyped
import { createDirectSockets as oldPolyfill } from "./fixtures/polyfill-5934266.mjs";

const helper = async (socketPolicy = allowAll) => track(await createSocketServer({ port: 0, socketPolicy }), (s) => s.close());
const old = (url: string) => track(oldPolyfill({ url }), (d: any) => d.close());

async function readAll(readable: ReadableStream<Uint8Array>): Promise<string> {
  let text = "";
  for await (const chunk of readable as any) text += new TextDecoder().decode(chunk);
  return text;
}

describe("an old polyfill against this helper", () => {
  it("TCP: connects, echoes, reads to the end", async () => {
    const echo = await startEcho();
    const { TCPSocket } = old((await helper()).url);
    const s = new TCPSocket("127.0.0.1", echo);
    const { readable, writable, remotePort } = await s.opened;
    expect(remotePort).toBe(echo);
    const w = writable.getWriter();
    await w.write(new TextEncoder().encode("old"));
    await w.close();
    expect(await readAll(readable)).toBe("old");
  });

  it("TCP: close() with the reader and writer still held closes the socket (the peer sees the end)", async () => {
    let ended!: () => void;
    const gone = new Promise<void>((r) => (ended = r));
    const peer = createServer((c) => { c.on("close", () => ended()); c.resume(); });
    track(peer, (p) => new Promise<void>((r) => p.close(() => r())));
    await new Promise<void>((r) => peer.listen(0, "127.0.0.1", () => r()));
    const { TCPSocket } = old((await helper()).url);
    const s = new TCPSocket("127.0.0.1", (peer.address() as AddressInfo).port);
    const { readable, writable } = await s.opened;
    readable.getReader().read().catch(() => {});
    writable.getWriter();
    await s.close();
    await gone;
    await s.closed;
  });

  it("TCP: a refusal keeps its code", async () => {
    const free = createServer();
    await new Promise<void>((r) => free.listen(0, "127.0.0.1", () => r()));
    const port = (free.address() as AddressInfo).port;
    await new Promise<void>((r) => free.close(() => r()));
    const { TCPSocket } = old((await helper()).url);
    await expect(new TCPSocket("127.0.0.1", port).opened).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("a policy denial keeps its code EPERM", async () => {
    const { TCPSocket, UDPSocket } = old((await helper(orchidSocketPolicy)).url);
    await expect(new TCPSocket("127.0.0.1", 9).opened).rejects.toMatchObject({ code: "EPERM" });
    await expect(new UDPSocket({ localAddress: "127.0.0.1" }).opened).rejects.toMatchObject({ code: "EPERM" });
  });

  it("TCPServerSocket: accepts, and the accepted socket reads", async () => {
    const { TCPServerSocket } = old((await helper()).url);
    const server = new TCPServerSocket("127.0.0.1");
    const { readable, localPort } = await server.opened;
    const client = track(connect(localPort, "127.0.0.1"), (c) => c.destroy());
    client.write("in");
    const reader = readable.getReader();
    const { value: accepted } = await reader.read();
    const { readable: inbound } = await accepted.opened;
    const { value } = await inbound.getReader().read();
    expect(new TextDecoder().decode(value)).toBe("in");
    await server.close();
  });

  it("UDP: connected echo, and per-message remote fields are tolerated", async () => {
    const echo = await startUdpEcho();
    const { UDPSocket } = old((await helper()).url);
    const s = new UDPSocket({ remoteAddress: "127.0.0.1", remotePort: echo });
    const { readable, writable } = await s.opened;
    const w = writable.getWriter();
    await w.write({ data: new Uint8Array([7]), remoteAddress: "127.0.0.1", remotePort: echo });
    const { value } = await readable.getReader().read();
    expect([...value.data]).toEqual([7]);
    await s.close();
  });

  it("UDP: bound, sends to a peer and hears the answer with its source", async () => {
    const echo = await startUdpEcho();
    const { UDPSocket } = old((await helper()).url);
    const s = new UDPSocket({ localAddress: "127.0.0.1" });
    const { readable, writable, multicastController } = await s.opened;
    await writable.getWriter().write({ data: new Uint8Array([9]), remoteAddress: "127.0.0.1", remotePort: echo });
    const { value } = await readable.getReader().read();
    expect([...value.data]).toEqual([9]);
    expect(value.remotePort).toBe(echo);
    expect(multicastController.joinedGroups).toEqual([]);
    await s.close();
  });
});
