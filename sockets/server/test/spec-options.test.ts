// What the helper does with options the spec defines, and the one it adds for the
// newer polyfill (halfOpen). Old pages never send halfOpen and keep the old behaviour.
import { describe, it, expect } from "vitest";
import { createServer, connect, type AddressInfo, type Socket } from "node:net";
import { startServer, connectFactory, track, udpSocket } from "./helpers.js";
import type { TCPSocketOpenInfo, UDPSocketOpenInfo } from "@sockets/protocol";

/** A peer that says "bye" and ends its side as soon as a connection comes; records what it read after. */
async function byePeer() {
  let got = "";
  let done!: () => void;
  const finished = new Promise<void>((r) => (done = r));
  const server = createServer({ allowHalfOpen: true }, (c: Socket) => {
    c.end("bye");
    c.on("data", (d) => (got += d));
    c.on("end", () => done());
    c.on("error", () => done());
  });
  track(server, (s) => new Promise<void>((r) => s.close(() => r())));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return { port: (server.address() as AddressInfo).port, got: () => got, finished };
}

async function readAll(readable: ReadableStream<Uint8Array>) {
  let text = "";
  for await (const c of readable as any) text += new TextDecoder().decode(c);
  return text;
}

describe("TCP half-close", () => {
  it("halfOpen: after the peer's FIN this side can still write", async () => {
    const peer = await byePeer();
    const factory = connectFactory((await startServer()).url);
    const info = (await factory.connectTCP("127.0.0.1", peer.port, { halfOpen: true } as any).getOpened()) as unknown as TCPSocketOpenInfo;
    expect(await readAll(info.readable)).toBe("bye");
    const w = info.writable.getWriter();
    await w.write(new TextEncoder().encode("after"));
    await w.close();
    await peer.finished;
    expect(peer.got()).toBe("after");
  });

  it("halfOpen: closing this side first resolves once its end is sent, not when the peer ends", async () => {
    let peerEnded = false;
    let got = "";
    const server = createServer({ allowHalfOpen: true }, (c: Socket) => {
      c.on("data", (d) => (got += d));
      c.on("end", () => setTimeout(() => { peerEnded = true; c.end(); }, 500));
    });
    track(server, (x) => new Promise<void>((r) => x.close(() => r())));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const factory = connectFactory((await startServer()).url);
    const info = (await factory.connectTCP("127.0.0.1", (server.address() as AddressInfo).port, { halfOpen: true } as any).getOpened()) as unknown as TCPSocketOpenInfo;
    const w = info.writable.getWriter();
    await w.write(new TextEncoder().encode("x"));
    await w.close();
    expect(peerEnded).toBe(false);
    expect(await readAll(info.readable)).toBe("");
    expect(got).toBe("x");
  });

  it("without halfOpen (an old page), the peer's FIN ends this side too, as before", async () => {
    const peer = await byePeer();
    const factory = connectFactory((await startServer()).url);
    const handle = factory.connectTCP("127.0.0.1", peer.port);
    const info = (await handle.getOpened()) as unknown as TCPSocketOpenInfo;
    expect(await readAll(info.readable)).toBe("bye");
    await peer.finished;
    expect(peer.got()).toBe("");
  });

  it("a server with halfOpen gives accepted sockets that can write after the peer's FIN", async () => {
    const factory = connectFactory((await startServer()).url);
    const server = factory.listenTCP("127.0.0.1", { halfOpen: true } as any);
    const { localPort } = await server.getOpened();
    let got = "";
    const client = track(connect({ port: localPort, host: "127.0.0.1", allowHalfOpen: true }), (c) => c.destroy());
    const ended = new Promise<void>((r) => client.on("end", () => r()));
    client.on("data", (d) => (got += d));
    client.end("hi");
    const accepted = await server.accept();
    const info = (await accepted!.getOpened()) as unknown as TCPSocketOpenInfo;
    expect(await readAll(info.readable)).toBe("hi");
    const w = info.writable.getWriter();
    await w.write(new TextEncoder().encode("back"));
    await w.close();
    await ended;
    expect(got).toBe("back");
  });
});

describe("TCPServerSocket ipv6Only", () => {
  it("ipv6Only on :: refuses IPv4 connections; without it, IPv4 gets in", async () => {
    const factory = connectFactory((await startServer()).url);
    const reach = (port: number) => new Promise<string>((r) => connect(port, "127.0.0.1").on("connect", function (this: Socket) { this.destroy(); r("in"); }).on("error", (e: any) => r(e.code)));
    const only = await factory.listenTCP("::", { ipv6Only: true }).getOpened();
    expect(await reach(only.localPort)).toBe("ECONNREFUSED");
    const both = await factory.listenTCP("::", { ipv6Only: false }).getOpened();
    expect(await reach(both.localPort)).toBe("in");
  });
});

describe("UDP address family", () => {
  it("bound to an IPv6 address with no other hint, the socket is IPv6", async () => {
    const factory = connectFactory((await startServer()).url);
    const info = (await factory.openUDP({ localAddress: "::1" }).getOpened()) as unknown as UDPSocketOpenInfo;
    expect(info.localAddress).toBe("::1");
  });

  it("connected to an IPv6 address with no other hint, the socket is IPv6 and reaches it", async () => {
    const peer = udpSocket("udp6");
    peer.on("message", (m, r) => peer.send(m, r.port, r.address));
    await new Promise<void>((r) => peer.bind(0, "::1", () => r()));
    const factory = connectFactory((await startServer()).url);
    const info = (await factory.openUDP({ remoteAddress: "::1", remotePort: peer.address().port }).getOpened()) as unknown as UDPSocketOpenInfo;
    await info.writable.getWriter().write({ data: new Uint8Array([4]) });
    const { value } = await info.readable.getReader().read();
    expect([...value!.data]).toEqual([4]);
  });
});
