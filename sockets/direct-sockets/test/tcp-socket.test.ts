import { describe, it, expect } from "vitest";
import { startServer, startEcho, directSockets } from "./helpers.js";

describe("TCPSocket polyfill", () => {
  it("connects, echoes, and exposes spec OpenInfo", async () => {
    const echoPort = await startEcho();
    const server = await startServer();
    const { TCPSocket } = directSockets(server.url);

    const socket = new TCPSocket("127.0.0.1", echoPort);
    const { readable, writable, remotePort } = await socket.opened;
    expect(remotePort).toBe(echoPort);

    const writer = writable.getWriter();
    // Write an ArrayBuffer view AND a raw ArrayBuffer to prove BufferSource coercion.
    await writer.write(new TextEncoder().encode("ab"));
    await writer.write(new Uint8Array([99]).buffer); // ArrayBuffer -> must be coerced
    await writer.close();

    const reader = readable.getReader();
    let out = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      out += new TextDecoder().decode(value);
    }
    expect(out).toBe("abc");
    // As the spec has it, close() needs both streams unlocked.
    reader.releaseLock();
    writer.releaseLock();
    await socket.close();
  });
});
