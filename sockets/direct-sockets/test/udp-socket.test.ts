import { describe, it, expect } from "vitest";
import { startServer, startUdpEcho, directSockets } from "./helpers.js";

describe("UDPSocket polyfill (connected)", () => {
  it("echoes a datagram", async () => {
    const peerPort = await startUdpEcho();
    const server = await startServer();
    const { UDPSocket } = directSockets(server.url);
    const socket = new UDPSocket({ remoteAddress: "127.0.0.1", remotePort: peerPort });
    const { readable, writable } = await socket.opened;

    const writer = writable.getWriter();
    await writer.write({ data: new Uint8Array([1, 2, 3]).buffer }); // ArrayBuffer -> coerced
    const reader = readable.getReader();
    const { value } = await reader.read();
    expect(Array.from(value!.data)).toEqual([1, 2, 3]);
    // As the spec has it, close() needs both streams unlocked.
    writer.releaseLock();
    reader.releaseLock();
    await socket.close();
  });
});
