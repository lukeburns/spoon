import { describe, it, expect } from "vitest";
import { connect } from "node:net";
import { startServer, connectFactory, track } from "./helpers.js";
import { TcpServerHandle } from "../src/server-socket.js";

describe("listenTCP", () => {
  it("accepts an inbound connection and echoes through it", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url);
    const listener = factory.listenTCP("127.0.0.1");
    const { localPort } = await listener.getOpened();
    expect(localPort).toBeGreaterThan(0);

    // A raw client connects to the listened port and sends bytes.
    const client = track(connect(localPort, "127.0.0.1"), (c) => c.destroy());
    await new Promise<void>((res) => client.once("connect", () => res()));
    client.write("hi");

    const accepted = await listener.accept();
    expect(accepted).toBeTruthy();
    const open = await accepted!.getOpened();
    const reader = open.readable.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value!)).toBe("hi");
  });
});

describe("TcpServerHandle reset-before-accept regression", () => {
  it("a client that resets before accept() does not crash the server; subsequent accept echoes bytes", async () => {
    // Use TcpServerHandle directly (no RPC layer) to target the fix precisely.
    const serverHandle = track(new TcpServerHandle("127.0.0.1"), (h) => h.close());
    const { localPort } = await serverHandle.getOpened();

    // Client 1: connect, wait for TCP handshake, then immediately destroy (ECONNRESET)
    // before accept() is called. Prior to the fix, the raw socket would sit in #pending
    // without an error listener, causing an uncaught exception on the reset.
    const client1 = track(connect(localPort, "127.0.0.1"), (c) => c.destroy());
    await new Promise<void>((res) => client1.once("connect", res));
    client1.destroy();

    // Give the reset time to propagate to the server side.
    await new Promise<void>((res) => setTimeout(res, 50));

    // Client 2: connect and send data.
    const client2 = track(connect(localPort, "127.0.0.1"), (c) => c.destroy());
    await new Promise<void>((res) => client2.once("connect", res));
    client2.write("hello");

    // Drain the first (reset) handle — proves the server did NOT crash.
    const h1 = await serverHandle.accept();
    expect(h1).not.toBeNull();

    // Accept and verify the second (live) connection.
    const h2 = await serverHandle.accept();
    expect(h2).not.toBeNull();
    const { readable } = await h2!.getOpened();
    const reader = readable.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value!)).toBe("hello");

    h1![Symbol.dispose]();
  });
});
