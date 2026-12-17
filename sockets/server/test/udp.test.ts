import { describe, it, expect } from "vitest";
import { startServer, connectFactory, startUdpEcho } from "./helpers.js";
import type { UDPSocketOpenInfo } from "@sockets/protocol";

describe("openUDP (connected mode)", () => {
  it("sends and receives a datagram", async () => {
    const peerPort = await startUdpEcho();
    const server = await startServer();
    const factory = connectFactory(server.url);

    const handle = factory.openUDP({ remoteAddress: "127.0.0.1", remotePort: peerPort });
    // Stubify<ReadableStream<UDPMessage>> is not a capnweb BaseType so the type gets mangled;
    // the runtime value IS UDPSocketOpenInfo — cast to the correct type.
    const open = (await handle.getOpened()) as unknown as UDPSocketOpenInfo;

    const writer = open.writable.getWriter();
    await writer.write({ data: new TextEncoder().encode("ping") });

    const reader = open.readable.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value!.data)).toBe("ping");
    await handle.close();
  });
});
