import { describe, it, expect } from "vitest";
import { createServer, type AddressInfo } from "node:net";
import { newWebSocketRpcSession } from "capnweb";
import { WebSocket as WsClient } from "ws";
import { createSocketServer, allowAll } from "../src/index.js";
import { startServer, connectFactory, portFree, track } from "./helpers.js";
import type { SocketFactory, TCPServerSocketOpenInfo } from "@sockets/protocol";

describe("server lifecycle: listen errors + dead-connection cleanup", () => {
  // Regression: createSocketServer's own listen used to have no error handler,
  // so EADDRINUSE was an uncaught exception that crashed the process and left
  // the startup promise pending forever (the auto-restart launcher's crash loop).
  it("rejects createSocketServer when its own port is occupied (no hang/crash)", async () => {
    const occupied = await startServer();
    const port = occupied.port;
    const start = createSocketServer({ port, socketPolicy: allowAll });
    track(start, (p) => p.then((s) => s.close(), () => {})); // close it if it ever resolves
    const outcome = await Promise.race([
      start.then(() => null, (e: Error & { code?: string }) => e),
      new Promise<"hang">((r) => setTimeout(() => r("hang"), 2000)),
    ]);
    expect(outcome, "should reject, not hang").not.toBe("hang");
    expect((outcome as { code?: string } | null)?.code).toBe("EADDRINUSE");
  });

  // Regression: a TCPServerSocket listening on an in-use port should surface the
  // error on getOpened(), not crash the helper.
  it("rejects listenTCP getOpened() when the listen port is occupied", async () => {
    const blocker = track(createServer().listen(0, "127.0.0.1"), (b) => b.close());
    await new Promise<void>((r) => blocker.once("listening", () => r()));
    const port = (blocker.address() as AddressInfo).port;
    const server = await startServer();
    const factory = connectFactory(server.url);
    await expect(
      factory.listenTCP("127.0.0.1", { localPort: port }).getOpened(),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
  });

  // Regression: a clean client disconnect releases the listening port.
  it("releases the listening port on client disconnect", async () => {
    const server = await startServer();
    const ws = track(new WsClient(server.url), (w) => w.terminate());
    await new Promise<void>((r) => ws.once("open", () => r()));
    const factory = newWebSocketRpcSession<SocketFactory>(ws as unknown as WebSocket);
    const open = (await factory.listenTCP("127.0.0.1").getOpened()) as unknown as TCPServerSocketOpenInfo;
    const port = open.localPort;
    expect(await portFree(port)).toBe(false);

    ws.terminate();
    let freed = false;
    for (let i = 0; i < 40 && !freed; i++) {
      freed = await portFree(port);
      if (!freed) await new Promise((r) => setTimeout(r, 100));
    }
    expect(freed, "port should release on disconnect").toBe(true);
  });

  // Regression: a connection that goes dead WITHOUT a FIN (killed/slept/network-
  // dropped page) used to leak forever. The ping/pong heartbeat now detects it.
  it("detects a dead (no-FIN) connection via heartbeat and releases the port", async () => {
    const server = await startServer({ heartbeatIntervalMs: 150 });
    const ws = track(new WsClient(server.url), (w) => w.terminate());
    await new Promise<void>((r) => ws.once("open", () => r()));
    const factory = newWebSocketRpcSession<SocketFactory>(ws as unknown as WebSocket);
    const open = (await factory.listenTCP("127.0.0.1").getOpened()) as unknown as TCPServerSocketOpenInfo;
    const port = open.localPort;
    expect(await portFree(port)).toBe(false);

    // Freeze the client: pause its socket so it can neither pong nor send a FIN.
    (ws as unknown as { _socket: { pause: () => void } })._socket.pause();

    let freed = false;
    for (let i = 0; i < 30 && !freed; i++) {
      freed = await portFree(port);
      if (!freed) await new Promise((r) => setTimeout(r, 100));
    }
    expect(freed, "dead connection should be detected and the port released").toBe(true);
  });
});
