import { describe, it, expect } from "vitest";
import { startServer, connectFactory } from "./helpers.js";
import type { UDPSocketOpenInfo } from "@sockets/protocol";

const GROUP = "239.255.13.37";
const GROUP_LEAVE = "239.255.13.42";
// SSM groups must be in the 232.0.0.0/8 source-specific-multicast range.
const SSM_GROUP_OK = "232.1.2.4";
const SSM_GROUP_FILTERED = "232.1.2.5";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

// Read one datagram within `ms`, else reject with a clear message so a
// non-delivery fails fast instead of hanging to the suite timeout.
async function readWithin<T>(
  reader: ReadableStreamDefaultReader<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`no ${label} datagram within ${ms}ms`)), ms);
  });
  try {
    const result = (await Promise.race([reader.read(), timeout])) as ReadableStreamReadResult<T>;
    if (result.done) throw new Error(`stream ended before ${label} datagram`);
    return result.value;
  } finally {
    clearTimeout(timer);
  }
}

// Assert NO datagram arrives within `ms` — the negative multicast assertion.
async function expectQuiet<T>(reader: ReadableStreamDefaultReader<T>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = new Promise<"quiet">((res) => {
    timer = setTimeout(() => res("quiet"), ms);
  });
  const outcome = await Promise.race([reader.read().then(() => "received" as const), quiet]);
  clearTimeout(timer);
  if (outcome !== "quiet") {
    throw new Error("received a datagram that should have been filtered/dropped");
  }
}

describe("UDP multicast", () => {
  it.skipIf(!process.env.MULTICAST_TESTS)("joins a group and receives a datagram looped back to it", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url);
    // Bound on a fixed port so the sender can target the group:port.
    const port = 41234;
    const handle = factory.openUDP({
      localAddress: "0.0.0.0",
      localPort: port,
      multicastLoopback: true,
      multicastAllowAddressSharing: true,
    });
    // Stubify<ReadableStream<UDPMessage>> is not a capnweb BaseType so the type gets mangled;
    // the runtime value IS UDPSocketOpenInfo — cast to the correct type.
    const open = await handle.getOpened() as unknown as UDPSocketOpenInfo;
    expect(open.multicastController).toBeTruthy();
    await open.multicastController!.joinGroup(GROUP);

    // Send to the multicast group from a second bound socket on the server side.
    const sender = factory.openUDP({ localAddress: "0.0.0.0", multicastLoopback: true });
    const sopen = await sender.getOpened();
    await sopen.writable.getWriter().write({ data: new TextEncoder().encode("mc"), remoteAddress: GROUP, remotePort: port });

    const reader = open.readable.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value!.data)).toBe("mc");

    await handle.close();
    await sender.close();
  });

  it.skipIf(!process.env.MULTICAST_TESTS)("stops receiving group traffic after leaveGroup", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url);
    const port = 41271;
    const recv = factory.openUDP({
      localAddress: "0.0.0.0",
      localPort: port,
      multicastLoopback: true,
      multicastAllowAddressSharing: true,
    });
    const recvOpen = await recv.getOpened() as unknown as UDPSocketOpenInfo;
    await recvOpen.multicastController!.joinGroup(GROUP_LEAVE);

    const sender = factory.openUDP({ localAddress: "0.0.0.0", multicastLoopback: true });
    const writer = (await sender.getOpened()).writable.getWriter();
    const reader = recvOpen.readable.getReader();

    // While joined, the group datagram is delivered.
    await writer.write({ data: enc("before"), remoteAddress: GROUP_LEAVE, remotePort: port });
    expect(dec((await readWithin(reader, 2000, "before")).data)).toBe("before");

    // After leaving, a datagram to the same group is no longer delivered.
    await recvOpen.multicastController!.leaveGroup(GROUP_LEAVE);
    await new Promise((r) => setTimeout(r, 150)); // let the drop settle in the kernel
    await writer.write({ data: enc("after"), remoteAddress: GROUP_LEAVE, remotePort: port });
    await expectQuiet(reader, 800);

    await recv.close();
    await sender.close();
  });

  it.skipIf(!process.env.MULTICAST_TESTS)("source-specific membership filters by source address", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url);

    const sender = factory.openUDP({ localAddress: "0.0.0.0", multicastLoopback: true });
    const writer = (await sender.getOpened()).writable.getWriter();

    // Loopback multicast egresses the default interface, so the source address
    // is the machine's interface IP — discover it rather than hardcode a LAN IP.
    const discoverPort = 41280;
    const probe = factory.openUDP({
      localAddress: "0.0.0.0",
      localPort: discoverPort,
      multicastLoopback: true,
      multicastAllowAddressSharing: true,
    });
    const probeOpen = await probe.getOpened() as unknown as UDPSocketOpenInfo;
    await probeOpen.multicastController!.joinGroup("239.255.13.41");
    await writer.write({ data: enc("probe"), remoteAddress: "239.255.13.41", remotePort: discoverPort });
    const source = (await readWithin(probeOpen.readable.getReader(), 2000, "probe")).remoteAddress;
    expect(source).toBeTruthy();
    await probe.close();

    // (source, group) join → traffic from the matching source IS delivered.
    const okPort = 41281;
    const ok = factory.openUDP({
      localAddress: "0.0.0.0",
      localPort: okPort,
      multicastLoopback: true,
      multicastAllowAddressSharing: true,
    });
    const okOpen = await ok.getOpened() as unknown as UDPSocketOpenInfo;
    await okOpen.multicastController!.joinGroup(SSM_GROUP_OK, { sourceAddress: source! });
    await writer.write({ data: enc("ssm"), remoteAddress: SSM_GROUP_OK, remotePort: okPort });
    expect(dec((await readWithin(okOpen.readable.getReader(), 2000, "ssm")).data)).toBe("ssm");
    await ok.close();

    // (wrong-source, group) join → traffic from the real source is filtered out.
    const noPort = 41282;
    const no = factory.openUDP({
      localAddress: "0.0.0.0",
      localPort: noPort,
      multicastLoopback: true,
      multicastAllowAddressSharing: true,
    });
    const noOpen = await no.getOpened() as unknown as UDPSocketOpenInfo;
    await noOpen.multicastController!.joinGroup(SSM_GROUP_FILTERED, { sourceAddress: "127.0.0.1" });
    await writer.write({ data: enc("nope"), remoteAddress: SSM_GROUP_FILTERED, remotePort: noPort });
    await expectQuiet(noOpen.readable.getReader(), 800);
    await no.close();

    await sender.close();
  });

  it("multicastController is present in bound mode", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url);
    const handle = factory.openUDP({ localAddress: "0.0.0.0" });
    const open = await handle.getOpened();
    expect(open.multicastController).toBeTruthy();
    await handle.close();
  });

  it("multicastController is absent in connected mode", async () => {
    const server = await startServer();
    const factory = connectFactory(server.url);
    // Connected mode: remoteAddress set, no localAddress
    const handle = factory.openUDP({ remoteAddress: "127.0.0.1", remotePort: 12345 });
    const open = await handle.getOpened();
    expect(open.multicastController).toBeUndefined();
    await handle.close();
  });
});
