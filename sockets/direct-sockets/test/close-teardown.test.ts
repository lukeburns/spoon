/**
 * Smoke test: calling the polyfill's close() while a single socket is still open
 * (a live bridged-stream RPC in flight) emits no unhandled rejection.
 *
 * SCOPE / KNOWN GAP: this only covers simple, single-socket teardown, which
 * capnweb 0.8.0's ignoreUnhandledRejections path already keeps clean. It does
 * NOT reproduce the real teardown leak: under a full CapTP-session teardown
 * (multiple bridged server+connection sockets with parked accept()/read loops,
 * disposed together) capnweb 0.8.0 leaks ~2 unhandledRejections. That trigger
 * lives in capnweb's handshake-established stream-pull state and cannot be
 * synthesized from raw @sockets calls (parked reads ×N, bidirectional echo, and
 * two-listeners topologies all stay clean). The fix belongs in the consumer's
 * session/netlayer teardown (cancel the parked loops + close the sockets before
 * disposing the capnweb session); these scenarios won't catch a regression in
 * that path. Kept only as a narrow guard that simple close() stays quiet.
 */
import { describe, it, expect } from "vitest";
import { createDirectSockets } from "../src/index.js";
import { startServer, startEcho } from "./helpers.js";

// Run `body`, capturing any process-level unhandled error during teardown + a
// short settle window. Returns the captured errors (expected: none).
async function teardownIsClean(body: (url: string) => Promise<void>): Promise<unknown[]> {
  const captured: unknown[] = [];
  const onUnhandled = (e: unknown) => captured.push(e);
  process.on("unhandledRejection", onUnhandled);
  process.on("uncaughtException", onUnhandled);
  try {
    const server = await startServer();
    await body(server.url);
    await new Promise((r) => setTimeout(r, 200)); // let aborted-call rejections surface
  } finally {
    process.off("unhandledRejection", onUnhandled);
    process.off("uncaughtException", onUnhandled);
  }
  return captured;
}

describe("connection close() with live streams emits no unhandled error", () => {
  it("TCPSocket with a pending read", async () => {
    const echoPort = await startEcho();
    const captured = await teardownIsClean(async (url) => {
      const ds = createDirectSockets({ url });
      const socket = new ds.TCPSocket("127.0.0.1", echoPort);
      const { readable } = await socket.opened;
      readable.getReader().read().then(() => {}, () => {}); // in-flight bridged-stream RPC
      await ds.close();
    });
    expect(captured).toEqual([]);
  });

  it("TCPServerSocket with a parked accept()", async () => {
    const captured = await teardownIsClean(async (url) => {
      const ds = createDirectSockets({ url });
      const listener = new ds.TCPServerSocket("127.0.0.1");
      const { readable } = await listener.opened;
      readable.getReader().read().then(() => {}, () => {}); // parks handle.accept() server-side
      await new Promise((r) => setTimeout(r, 50));
      await ds.close();
    });
    expect(captured).toEqual([]);
  });

  it("UDPSocket with a pending read", async () => {
    const captured = await teardownIsClean(async (url) => {
      const ds = createDirectSockets({ url });
      const socket = new ds.UDPSocket({ localAddress: "127.0.0.1" });
      const { readable } = await socket.opened;
      readable.getReader().read().then(() => {}, () => {});
      await ds.close();
    });
    expect(captured).toEqual([]);
  });
});
