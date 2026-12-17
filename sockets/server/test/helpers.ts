import { afterEach } from "vitest";
import { newWebSocketRpcSession, type RpcStub } from "capnweb";
import { createServer, type AddressInfo } from "node:net";
import { createSocket, type Socket } from "node:dgram";
import { createSocketServer, allowAll, type SocketServer, type SocketServerOptions } from "../src/index.js";
import type { SocketFactory } from "@sockets/protocol";

// Every resource started through these helpers is registered here and closed
// after each test — so a mid-test failure can't leak a server/socket/port into
// the next test. Importing this module auto-registers the afterEach hook.
const closers: Array<() => unknown> = [];

afterEach(async () => {
  const pending = closers.splice(0).reverse(); // LIFO: clients before servers
  await Promise.allSettled(pending.map((c) => Promise.resolve().then(c)));
});

/** Register an arbitrary teardown to run after the current test. Returns `resource`. */
export function track<T>(resource: T, close: (r: T) => unknown): T {
  closers.push(() => close(resource));
  return resource;
}

/**
 * Start a SocketServer on an ephemeral port. Defaults to `allowAll` (integration
 * tests exercise real loopback sockets, which the default orchidSocketPolicy
 * denies). Auto-closed after the test.
 */
export async function startServer(options?: SocketServerOptions): Promise<SocketServer> {
  const server = await createSocketServer({ port: 0, socketPolicy: allowAll, ...options });
  return track(server, (s) => s.close());
}

/** Connect a capnweb client to `url`. The session is disposed after the test. */
export function connectFactory(url: string): RpcStub<SocketFactory> {
  return track(newWebSocketRpcSession<SocketFactory>(url), (s) => s[Symbol.dispose]?.());
}

/** A TCP echo server on an ephemeral 127.0.0.1 port; returns the port. Auto-closed. */
export function startEcho(): Promise<number> {
  const echo = createServer((s) => s.pipe(s));
  track(echo, () => new Promise<void>((r) => echo.close(() => r())));
  return new Promise((res) => echo.listen(0, "127.0.0.1", () => res((echo.address() as AddressInfo).port)));
}

/** True if `port` on 127.0.0.1 is bindable (i.e. not currently held). */
export function portFree(port: number): Promise<boolean> {
  return new Promise((res) => {
    const s = createServer();
    s.once("error", () => res(false));
    s.listen(port, "127.0.0.1", () => s.close(() => res(true)));
  });
}

/** A dgram socket, auto-closed after the test. Caller binds/configures it. */
export function udpSocket(type: "udp4" | "udp6" = "udp4"): Socket {
  const sock = createSocket(type);
  return track(sock, () => new Promise<void>((r) => {
    try { sock.close(() => r()); } catch { r(); }
  }));
}

/** A UDP echo peer on an ephemeral 127.0.0.1 port; returns the port. Auto-closed. */
export function startUdpEcho(): Promise<number> {
  const peer = udpSocket();
  peer.on("message", (msg, rinfo) => peer.send(msg, rinfo.port, rinfo.address));
  return new Promise((res) => peer.bind(0, "127.0.0.1", () => res(peer.address().port)));
}
