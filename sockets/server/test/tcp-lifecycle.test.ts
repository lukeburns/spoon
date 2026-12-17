import { describe, it, expect } from "vitest";
import { startServer, connectFactory, startEcho } from "./helpers.js";

describe("TCP lifecycle", () => {
  it("rejects getOpened() with ECONNREFUSED when the port is closed", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url);
    // Port 1 on loopback refuses connections.
    const handle = factory.connectTCP("127.0.0.1", 1);
    await expect(handle.getOpened()).rejects.toMatchObject({ code: "ECONNREFUSED" });
    await expect(handle.getOpened()).rejects.toThrow(/ECONNREFUSED/);
  });

  it("resolves getClosed() after close()", async () => {
    const echoPort = await startEcho();
    const server = await startServer();
    const factory = connectFactory(server.url);
    const handle = factory.connectTCP("127.0.0.1", echoPort);
    await handle.getOpened();
    const closed = handle.getClosed();
    await handle.close();
    await expect(closed).resolves.toBeUndefined();
  });
});
