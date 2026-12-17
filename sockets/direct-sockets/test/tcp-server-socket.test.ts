import { describe, it, expect } from "vitest";
import { connect } from "node:net";
import { startServer, directSockets, track } from "./helpers.js";

describe("TCPServerSocket polyfill", () => {
  it("yields accepted TCPSocket instances on its readable", async () => {
    const server = await startServer();
    const { TCPServerSocket } = directSockets(server.url);
    const listener = new TCPServerSocket("127.0.0.1");
    const { readable, localPort } = await listener.opened;

    const client = track(connect(localPort, "127.0.0.1"), (c) => c.destroy());
    await new Promise<void>((res) => client.once("connect", () => res()));
    client.write("yo");

    const reader = readable.getReader();
    const { value: accepted } = await reader.read();
    const { readable: inbound } = await accepted!.opened;
    const { value: bytes } = await inbound.getReader().read();
    expect(new TextDecoder().decode(bytes!)).toBe("yo");
  });
});
