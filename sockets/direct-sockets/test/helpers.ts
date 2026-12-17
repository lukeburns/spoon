import { afterEach } from "vitest";
import { createServer, type AddressInfo } from "node:net";
import { createSocket, type Socket } from "node:dgram";
import { createSocketServer, allowAll, type SocketServer } from "@sockets/server";
import { createDirectSockets, type DirectSockets } from "../src/index.js";

// Every resource started through these helpers is closed after each test, so a
// mid-test failure can't leak a server/socket/port. Importing this module
// auto-registers the afterEach hook.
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

/** A relay SocketServer (allowAll) on an ephemeral port. Auto-closed. */
export async function startServer(): Promise<SocketServer> {
  return track(await createSocketServer({ port: 0, socketPolicy: allowAll }), (s) => s.close());
}

/** A polyfill instance bound to `url` (its connection is disposed after the test). */
export function directSockets(url: string): DirectSockets {
  return track(createDirectSockets({ url }), (d) => d.close());
}

/** A TCP echo server on an ephemeral 127.0.0.1 port; returns the port. Auto-closed. */
export function startEcho(): Promise<number> {
  const echo = createServer((s) => s.pipe(s));
  track(echo, () => new Promise<void>((r) => echo.close(() => r())));
  return new Promise((res) => echo.listen(0, "127.0.0.1", () => res((echo.address() as AddressInfo).port)));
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
