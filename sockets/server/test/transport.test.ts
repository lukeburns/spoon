import { describe, it, expect } from "vitest";
import { startServer, connectFactory } from "./helpers.js";

describe("capnweb transport", () => {
  it("answers ping over a localhost WebSocket", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url) as unknown as { ping(): Promise<string> };
    expect(await factory.ping()).toBe("pong");
  });

  it("rejects a connection denied by authorize()", async () => {
    const server = await startServer({ authorize: () => false });
    const factory = connectFactory(server.url) as unknown as { ping(): Promise<string> };
    await expect(factory.ping()).rejects.toBeTruthy();
  });
});
