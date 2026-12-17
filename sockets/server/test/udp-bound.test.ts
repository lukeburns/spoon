import { describe, it, expect } from "vitest";
import { startServer, connectFactory, udpSocket } from "./helpers.js";
import type { UDPSocketOpenInfo } from "@sockets/protocol";

describe("openUDP (bound mode)", () => {
  it("receives a datagram sent to its bound port", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url);
    const handle = factory.openUDP({ localAddress: "127.0.0.1" });
    // Stubify<ReadableStream<UDPMessage>> is not a capnweb BaseType so the type gets mangled;
    // the runtime value IS UDPSocketOpenInfo — cast to the correct type.
    const open = (await handle.getOpened()) as unknown as UDPSocketOpenInfo;
    expect(open.localPort).toBeGreaterThan(0);

    const peer = udpSocket();
    await new Promise<void>((res) => peer.send(new Uint8Array([7]), open.localPort, "127.0.0.1", () => res()));

    const reader = open.readable.getReader();
    const { value } = await reader.read();
    expect(Array.from(value!.data)).toEqual([7]);
    expect(value!.remotePort).toBeGreaterThan(0);
    await handle.close();
  });
});
