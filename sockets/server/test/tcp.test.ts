import { describe, it, expect } from "vitest";
import { startServer, connectFactory, startEcho } from "./helpers.js";

describe("connectTCP", () => {
  it("round-trips bytes through a real TCP echo server", async () => {
    const echoPort = await startEcho();
    const server = await startServer();
    const factory = connectFactory(server.url);

    const handle = factory.connectTCP("127.0.0.1", echoPort);
    const open = await handle.getOpened();
    expect(open.remotePort).toBe(echoPort);

    const writer = open.writable.getWriter();
    await writer.write(new TextEncoder().encode("hello"));
    await writer.close();

    const reader = open.readable.getReader();
    let received = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      received += new TextDecoder().decode(value);
    }
    expect(received).toBe("hello");
  });
});
