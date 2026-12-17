// A page can open a socket and go before it asks how that went (a second tab of the
// same site, on a port the first one has). The refusal is then nobody's, and must not
// end the helper, which every page shares. Node ends a process on such a rejection.
import { describe, it, expect } from "vitest";
import { createServer, type AddressInfo } from "node:net";
import { createSocket } from "node:dgram";
import { TcpServerHandle } from "../src/server-socket.js";
import { connectTcp } from "../src/tcp.js";
import { UdpSocketHandle } from "../src/udp.js";

async function unhandled(run: () => unknown): Promise<unknown[]> {
  const seen: unknown[] = [];
  const others = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (e) => seen.push(e));
  try { run(); await new Promise((r) => setTimeout(r, 150)); } finally {
    process.removeAllListeners("unhandledRejection");
    for (const l of others) process.on("unhandledRejection", l);
  }
  return seen;
}

describe("a refusal nobody asks about", () => {
  it("a port in use, TCP; and whoever does ask still hears of it", async () => {
    const first = createServer();
    await new Promise<void>((r) => first.listen(0, "127.0.0.1", r));
    const localPort = (first.address() as AddressInfo).port;
    let second!: TcpServerHandle;
    expect(await unhandled(() => { second = new TcpServerHandle("127.0.0.1", { localPort }); })).toEqual([]);
    await expect(second.getOpened()).rejects.toMatchObject({ code: "EADDRINUSE" });
    first.close();
  });

  it("a connection refused", async () => {
    const gone = createServer();
    await new Promise<void>((r) => gone.listen(0, "127.0.0.1", r));
    const { port } = gone.address() as AddressInfo;
    await new Promise((r) => gone.close(r));
    expect(await unhandled(() => connectTcp("127.0.0.1", port))).toEqual([]);
  });

  it("a port in use, UDP", async () => {
    const first = createSocket("udp4");
    await new Promise<void>((r) => first.bind(0, "127.0.0.1", r));
    const localPort = first.address().port;
    expect(await unhandled(() => new UdpSocketHandle({ localAddress: "127.0.0.1", localPort }, () => true, {}))).toEqual([]);
    first.close();
  });
});
