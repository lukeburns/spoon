/**
 * Regression guard: relay WebSocket drop → in-flight `opened` and `closed` reject.
 *
 * This contract is provided natively by the capnweb RPC layer (it rejects all
 * pending calls when the underlying transport closes). There is no bespoke
 * machinery in the polyfill for this; these tests exist purely to catch any
 * future regression that would silently swallow disconnect errors.
 */
import { describe, it, expect } from "vitest";
import { startServer, startEcho, directSockets } from "./helpers.js";

describe("disconnect", () => {
  it("rejects closed when the server goes away", async () => {
    const echoPort = await startEcho();
    const server = await startServer();
    const { TCPSocket } = directSockets(server.url);
    const socket = new TCPSocket("127.0.0.1", echoPort);
    await socket.opened;

    await server.close(); // drop the relay
    await expect(socket.closed).rejects.toBeTruthy();
  });

  it("rejects opened for a new socket after the relay goes away", async () => {
    const echoPort = await startEcho();
    const server = await startServer();
    const { TCPSocket } = directSockets(server.url);

    // Establish and close the relay — the shared capnweb session is now broken.
    const socket = new TCPSocket("127.0.0.1", echoPort);
    await socket.opened;
    await server.close();

    // A new socket tries the helper again (reconnect.test.ts); it is still gone.
    const socket2 = new TCPSocket("127.0.0.1", echoPort);
    await expect(socket2.opened).rejects.toBeTruthy();
  });
});
