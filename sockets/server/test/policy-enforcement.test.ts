import { describe, it, expect } from "vitest";
import { createSocketServer, orchidSocketPolicy, type SocketPolicy } from "../src/index.js";
import { connectFactory, track } from "./helpers.js";
import type { UDPSocketOpenInfo } from "@sockets/protocol";

// These servers need specific policies (the default orchid, or a composed one),
// so they're created directly rather than via startServer (which forces allowAll)
// — but still tracked for auto-cleanup.
const start = (options?: Parameters<typeof createSocketServer>[0]) =>
  createSocketServer({ port: 0, ...options }).then((s) => track(s, (x) => x.close()));

describe("policy enforcement — default orchidSocketPolicy", () => {
  it("denies connectTCP to loopback (EPERM, before any socket work)", async () => {
    const server = await start(); // default policy = orchidSocketPolicy
    const factory = connectFactory(server.url);
    await expect(factory.connectTCP("127.0.0.1", 22).getOpened()).rejects.toMatchObject({ code: "EPERM" });
  });

  it("denies UDP open to a non-ORCHID remote", async () => {
    const server = await start();
    const factory = connectFactory(server.url);
    await expect(factory.openUDP({ remoteAddress: "8.8.8.8", remotePort: 53 }).getOpened()).rejects.toMatchObject({ code: "EPERM" });
  });

  it("denies listenTCP on a non-ORCHID local address", async () => {
    const server = await start();
    const factory = connectFactory(server.url);
    await expect(factory.listenTCP("0.0.0.0").getOpened()).rejects.toMatchObject({ code: "EPERM" });
  });

  it("denies a bound UDP listener smuggled via ORCHID remoteAddress without remotePort", async () => {
    const server = await start();
    const factory = connectFactory(server.url);
    // ORCHID remote + no remotePort = bound mode in the server; the 0.0.0.0 bind
    // must be denied (the listener-bypass the security review found).
    await expect(
      factory.openUDP({ remoteAddress: "2001:20::1", localAddress: "0.0.0.0", localPort: 0 }).getOpened(),
    ).rejects.toMatchObject({ code: "EPERM" });
  });

  it("permits an ORCHID destination (policy passes; bind then fails as a network error, not a denial)", async () => {
    const server = await start();
    const factory = connectFactory(server.url);
    const handle = factory.listenTCP("2001:20::dead");
    const err = await handle.getOpened().then(() => null, (e: Error & { code?: string }) => e);
    // Error names are not preserved across capnweb RPC, but the code is: a real
    // bind failure (EADDRNOTAVAIL — no overlay), NOT a policy denial (EPERM).
    expect(err).toBeTruthy();
    expect(err!.code).not.toBe("EPERM");
  });
});

describe("policy enforcement — composed policy", () => {
  it("enforces join-group denial through the multicast controller", async () => {
    // Allow opens (so we can get a bound socket) but defer join-group to orchid (deny).
    const policy: SocketPolicy = (op, ctx) => (op.type === "join-group" ? orchidSocketPolicy(op, ctx) : true);
    const server = await start({ socketPolicy: policy });
    const factory = connectFactory(server.url);
    const open = (await factory.openUDP({ localAddress: "0.0.0.0" }).getOpened()) as unknown as UDPSocketOpenInfo;
    expect(open.multicastController).toBeTruthy();
    await expect(open.multicastController!.joinGroup("239.255.13.37")).rejects.toMatchObject({ code: "EPERM" });
  });

  it("enforces send-udp denial in the writable path", async () => {
    const policy: SocketPolicy = (op) => op.type !== "send-udp"; // deny all bound-mode sends
    const server = await start({ socketPolicy: policy });
    const factory = connectFactory(server.url);
    const open = (await factory.openUDP({ localAddress: "0.0.0.0" }).getOpened()) as unknown as UDPSocketOpenInfo;
    const writer = open.writable.getWriter();
    // The denied datagram errors the bridged stream; the rejection surfaces on
    // writer.closed (write() can resolve before the server-side sink rejects).
    await writer.write({ data: new Uint8Array([1]), remoteAddress: "8.8.8.8", remotePort: 53 }).catch(() => {});
    await expect(writer.closed).rejects.toMatchObject({ code: "EPERM" });
  });
});
