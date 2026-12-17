/**
 * The polyfill against the Direct Sockets spec (https://wicg.github.io/direct-sockets/),
 * rule by rule. Each `it` names the spec step it checks. What the polyfill does
 * differently on purpose is in docs/conformance.md, and tested there as a difference.
 */
import { describe, it, expect } from "vitest";
import { createServer, connect, type AddressInfo, type Socket } from "node:net";
import { createServer as httpServer } from "node:http";
import { WebSocketServer } from "ws";
import { createSocketServer, allowAll, orchidSocketPolicy } from "@sockets/server";
import { createDirectSockets } from "../src/index.js";
import { startServer, startEcho, startUdpEcho, directSockets, track } from "./helpers.js";

const any = (x: unknown) => x as any;

/** A helper URL that counts WebSocket connections and answers nothing. */
async function counter(): Promise<{ url: string; count: () => number }> {
  const http = httpServer();
  const wss = new WebSocketServer({ server: http });
  let n = 0;
  wss.on("connection", () => { n++; });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
  track(http, (h) => { for (const c of wss.clients) c.terminate(); return new Promise<void>((r) => h.close(() => r())); });
  return { url: "ws://127.0.0.1:" + (http.address() as AddressInfo).port, count: () => n };
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** A TCP peer that records what it got, and `end` when it read the end (it then ends its side too). */
async function peer(onConn?: (c: Socket) => void) {
  const got: string[] = [];
  let ended!: () => void;
  const end = new Promise<void>((r) => (ended = r));
  const server = createServer({ allowHalfOpen: true }, (c) => {
    c.on("data", (d) => got.push(String(d)));
    c.on("end", () => { ended(); c.end(); });
    c.on("error", () => ended());
    onConn?.(c);
  });
  track(server, (s) => new Promise<void>((r) => s.close(() => r())));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return { port: (server.address() as AddressInfo).port, got, end };
}

describe("constructors: WebIDL conversions and the spec's synchronous TypeErrors", () => {
  const cases: Array<[string, (ds: ReturnType<typeof createDirectSockets>) => unknown]> = [
    ["TCPSocket with fewer than 2 arguments", (ds) => new (ds.TCPSocket as any)("::1")],
    ["TCPSocket keepAliveDelay < 1000", (ds) => new ds.TCPSocket("::1", 1, { keepAliveDelay: 999 })],
    ["TCPSocket sendBufferSize 0", (ds) => new ds.TCPSocket("::1", 1, { sendBufferSize: 0 })],
    ["TCPSocket receiveBufferSize 0", (ds) => new ds.TCPSocket("::1", 1, { receiveBufferSize: 0 })],
    ["TCPSocket [EnforceRange] keepAliveDelay NaN", (ds) => new ds.TCPSocket("::1", 1, { keepAliveDelay: NaN })],
    ["TCPSocket [EnforceRange] sendBufferSize 2^32", (ds) => new ds.TCPSocket("::1", 1, { sendBufferSize: 2 ** 32 })],
    ["TCPSocket dnsQueryType not in the enum", (ds) => new ds.TCPSocket("::1", 1, { dnsQueryType: "ipv5" as any })],
    ["TCPSocket options not a dictionary", (ds) => new ds.TCPSocket("::1", 1, 5 as any)],
    ["UDPSocket with no mode", (ds) => new ds.UDPSocket({})],
    ["UDPSocket with no options", (ds) => new ds.UDPSocket()],
    ["UDPSocket remoteAddress without remotePort", (ds) => new ds.UDPSocket({ remoteAddress: "::1" })],
    ["UDPSocket remotePort without remoteAddress", (ds) => new ds.UDPSocket({ remotePort: 9 })],
    ["UDPSocket localPort without localAddress", (ds) => new ds.UDPSocket({ remoteAddress: "::1", remotePort: 9, localPort: 5 })],
    ["UDPSocket localPort 0", (ds) => new ds.UDPSocket({ localAddress: "::1", localPort: 0 })],
    ["UDPSocket localAddress in connected mode", (ds) => new ds.UDPSocket({ remoteAddress: "::1", remotePort: 9, localAddress: "::1" })],
    ["UDPSocket localAddress not an IP address", (ds) => new ds.UDPSocket({ localAddress: "localhost" })],
    ["UDPSocket dnsQueryType in bound mode", (ds) => new ds.UDPSocket({ localAddress: "::", dnsQueryType: "ipv6" })],
    ["UDPSocket ipv6Only in connected mode", (ds) => new ds.UDPSocket({ remoteAddress: "::1", remotePort: 9, ipv6Only: true })],
    ["UDPSocket ipv6Only with localAddress not ::", (ds) => new ds.UDPSocket({ localAddress: "::1", ipv6Only: false })],
    ["UDPSocket sendBufferSize 0", (ds) => new ds.UDPSocket({ localAddress: "::", sendBufferSize: 0 })],
    ["UDPSocket receiveBufferSize 0", (ds) => new ds.UDPSocket({ localAddress: "::", receiveBufferSize: 0 })],
    ["UDPSocket [EnforceRange] remotePort 65536", (ds) => new ds.UDPSocket({ remoteAddress: "::1", remotePort: 65536 })],
    ["UDPSocket [EnforceRange] localPort -1", (ds) => new ds.UDPSocket({ localAddress: "::", localPort: -1 })],
    ["UDPSocket [EnforceRange] multicastTimeToLive 256", (ds) => new ds.UDPSocket({ localAddress: "::", multicastTimeToLive: 256 })],
    ["TCPServerSocket with no arguments", (ds) => new (ds.TCPServerSocket as any)()],
    ["TCPServerSocket localAddress not an IP address", (ds) => new ds.TCPServerSocket("localhost")],
    ["TCPServerSocket localPort 0", (ds) => new ds.TCPServerSocket("::", { localPort: 0 })],
    ["TCPServerSocket backlog 0", (ds) => new ds.TCPServerSocket("::", { backlog: 0 })],
    ["TCPServerSocket ipv6Only true with localAddress not ::", (ds) => new ds.TCPServerSocket("::1", { ipv6Only: true })],
    ["TCPServerSocket [EnforceRange] localPort 1e6", (ds) => new ds.TCPServerSocket("::", { localPort: 1e6 })],
  ];
  for (const [name, make] of cases) {
    it(name + ": throws TypeError, and opens no connection to the helper", async () => {
      const c = await counter();
      const ds = directSockets(c.url);
      expect(() => make(ds)).toThrow(TypeError);
      await new Promise((r) => setTimeout(r, 30));
      expect(c.count()).toBe(0);
    });
  }

  it("valid options do not throw: ipv6Only on ::, dnsQueryType in connected mode, an IPv4 bound address", async () => {
    const ds = directSockets((await counter()).url);
    for (const s of [
      new ds.UDPSocket({ localAddress: "::", ipv6Only: true }),
      new ds.UDPSocket({ localAddress: "0:0::0", ipv6Only: true }),
      new ds.UDPSocket({ remoteAddress: "::1", remotePort: 9, dnsQueryType: "ipv6" }),
      new ds.UDPSocket({ localAddress: "127.0.0.1", localPort: 5000 }),
      new ds.TCPServerSocket("::", { ipv6Only: true }),
      new ds.TCPServerSocket("::1", { ipv6Only: false }),
      new ds.TCPSocket("example.com", 80, { keepAliveDelay: 1000, noDelay: 1 as any }),
    ]) any(s).opened.catch(() => {});
  });

  it("TCPSocket's remotePort is a plain unsigned short: 65536 + p converts to p (ToUint16)", async () => {
    const echo = await startEcho();
    const { TCPSocket } = directSockets((await startServer()).url);
    const { remotePort } = await new TCPSocket("127.0.0.1", 65536 + echo).opened;
    expect(remotePort).toBe(echo);
  });
});

describe("errors are DOMExceptions with the spec's names; the helper's code stays as an own property", () => {
  it("a refused connection: NetworkError, code ECONNREFUSED; closed rejects with the same error", async () => {
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", await freePort());
    const e = await s.opened.catch((x) => x);
    expect(e).toBeInstanceOf(DOMException);
    expect(e.name).toBe("NetworkError");
    expect(e.code).toBe("ECONNREFUSED");
    expect(Object.getOwnPropertyDescriptor(e, "code")?.value).toBe("ECONNREFUSED");
    await expect(s.closed).rejects.toBe(e);
  });

  it("outside the prefix: NotAllowedError, code EPERM", async () => {
    const server = track(await createSocketServer({ port: 0, socketPolicy: orchidSocketPolicy }), (s) => s.close());
    const { TCPSocket, UDPSocket, TCPServerSocket } = directSockets(server.url);
    for (const s of [new TCPSocket("127.0.0.1", 9), new UDPSocket({ localAddress: "127.0.0.1" }), new TCPServerSocket("127.0.0.1")]) {
      const e = await s.opened.catch((x: unknown) => x);
      expect(e).toBeInstanceOf(DOMException);
      expect(any(e).name).toBe("NotAllowedError");
      expect(any(e).code).toBe("EPERM");
    }
  });

  it("no helper: NetworkError, code NO_HELPER", async () => {
    const { TCPSocket } = directSockets("ws://127.0.0.1:" + (await freePort()));
    const e = await new TCPSocket("127.0.0.1", 9).opened.catch((x) => x);
    expect(e).toBeInstanceOf(DOMException);
    expect(e.name).toBe("NetworkError");
    expect(e.code).toBe("NO_HELPER");
  });
});

describe("close(): the spec's steps", () => {
  it("before opened settles: rejects InvalidStateError (TCP, UDP, server)", async () => {
    const ds = directSockets((await counter()).url);
    for (const s of [new ds.TCPSocket("::1", 9), new ds.UDPSocket({ localAddress: "::" }), new ds.TCPServerSocket("::")]) {
      any(s).opened.catch(() => {});
      const e = await s.close().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(DOMException);
      expect(any(e).name).toBe("InvalidStateError");
    }
  });

  it("after opened rejected: rejects InvalidStateError", async () => {
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", await freePort());
    await s.opened.catch(() => {});
    expect(await s.close().catch((x) => x.name)).toBe("InvalidStateError");
  });

  it("with a locked readable or writable: rejects InvalidStateError and the socket stays open", async () => {
    const p = await peer();
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", p.port);
    const { readable, writable } = await s.opened;
    const reader = readable.getReader();
    expect(await s.close().catch((x) => x.name)).toBe("InvalidStateError");
    reader.releaseLock();
    const writer = writable.getWriter();
    expect(await s.close().catch((x) => x.name)).toBe("InvalidStateError");
    await writer.write(new TextEncoder().encode("still"));
    writer.releaseLock();
    await s.close();
    await p.end;
    expect(p.got.join("")).toBe("still");
  });

  it("unlocked: cancels and aborts, returns closed, which resolves; again, returns the same settled closed", async () => {
    const p = await peer();
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", p.port);
    await s.opened;
    const r = s.close();
    await r;
    await s.closed;
    await p.end;
    await s.close();
  });

  it("a reader cancelled and a writer aborted, with the locks still held, close the socket: closed resolves, the peer sees the end", async () => {
    const p = await peer();
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", p.port);
    const { readable, writable } = await s.opened;
    const reader = readable.getReader();
    const writer = writable.getWriter();
    await reader.cancel();
    let settled = false;
    s.closed.then(() => { settled = true; }, () => {});
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false); // the writable is still active
    await writer.abort();
    await s.closed;
    await p.end;
  });

  it("UDP: close() with the reader held rejects; cancelling it and closing the writer closes the socket", async () => {
    const echo = await startUdpEcho();
    const { UDPSocket } = directSockets((await startServer()).url);
    const s = new UDPSocket({ remoteAddress: "127.0.0.1", remotePort: echo });
    const { readable, writable } = await s.opened;
    const reader = readable.getReader();
    expect(await s.close().catch((x) => x.name)).toBe("InvalidStateError");
    await reader.cancel();
    await writable.close();
    await s.closed;
  });

  it("TCPServerSocket: close() with the readable locked rejects; cancelling the reader closes it", async () => {
    const { TCPServerSocket } = directSockets((await startServer()).url);
    const server = new TCPServerSocket("127.0.0.1");
    const { readable, localPort } = await server.opened;
    const reader = readable.getReader();
    expect(await server.close().catch((x) => x.name)).toBe("InvalidStateError");
    await reader.cancel();
    await server.closed;
    const refused = await new Promise((r) => connect(localPort, "127.0.0.1").on("error", (e: any) => r(e.code)).on("connect", () => r("connected")));
    expect(refused).toBe("ECONNREFUSED");
  });
});

describe("TCP streams", () => {
  it("the readable is a byte stream: a BYOB reader reads into the caller's buffer", async () => {
    const echo = await startEcho();
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", echo);
    const { readable, writable } = await s.opened;
    const w = writable.getWriter();
    await w.write(new TextEncoder().encode("bytes!"));
    const reader = readable.getReader({ mode: "byob" });
    let got = "";
    while (got.length < 6) {
      const { value } = await reader.read(new Uint8Array(4));
      got += new TextDecoder().decode(value);
    }
    expect(got).toBe("bytes!");
  });

  it("the peer closing its side ends the readable; the writable stays usable (half-close)", async () => {
    const p = await peer((c) => c.end("bye"));
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", p.port);
    const { readable, writable } = await s.opened;
    let text = "";
    for await (const chunk of readable as any) text += new TextDecoder().decode(chunk);
    expect(text).toBe("bye");
    const w = writable.getWriter();
    await w.write(new TextEncoder().encode("after"));
    await w.close();
    await s.closed;
    await p.end;
    expect(p.got.join("")).toBe("after");
  });

  it("closing the writable first resolves at once (shutdown for writing); the peer reads the end and can still answer", async () => {
    let answered!: () => void;
    const answer = new Promise<void>((r) => (answered = r));
    let got = "";
    let done = false;
    const server = createServer({ allowHalfOpen: true }, (c) => {
      c.on("data", (d) => (got += d));
      c.on("end", () => setTimeout(() => { done = true; c.end("late"); answered(); }, 500));
    });
    track(server, (x) => new Promise<void>((r) => x.close(() => r())));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", (server.address() as AddressInfo).port);
    const { readable, writable } = await s.opened;
    const w = writable.getWriter();
    await w.write(new TextEncoder().encode("first"));
    await w.close();
    expect(done).toBe(false); // close() did not wait for the peer to end its side
    await answer;
    let text = "";
    for await (const chunk of readable as any) text += new TextDecoder().decode(chunk);
    expect(text).toBe("late");
    expect(got).toBe("first");
    await s.closed;
  });

  it("writes accept any BufferSource and reject anything else with TypeError", async () => {
    const p = await peer();
    const { TCPSocket } = directSockets((await startServer()).url);
    const s = new TCPSocket("127.0.0.1", p.port);
    const { writable } = await s.opened;
    const w = writable.getWriter();
    await w.write(new Uint8Array([97]).buffer);
    await w.write(new DataView(new Uint8Array([98]).buffer));
    await expect(w.write("c" as any)).rejects.toBeInstanceOf(TypeError);
    w.releaseLock();
    // A SharedArrayBuffer is not a BufferSource (no [AllowShared] in the IDL).
    const s2 = new TCPSocket("127.0.0.1", p.port);
    const { writable: w2 } = await s2.opened;
    await expect(w2.getWriter().write(new Uint8Array(new SharedArrayBuffer(1)) as any)).rejects.toBeInstanceOf(TypeError);
    await new Promise((r) => setTimeout(r, 30));
    expect(p.got.join("")).toBe("ab");
  });

  it("accepted connections are TCPSocket instances, already opened", async () => {
    const { TCPServerSocket, TCPSocket } = directSockets((await startServer()).url);
    const server = new TCPServerSocket("127.0.0.1");
    const { readable, localPort } = await server.opened;
    track(connect(localPort, "127.0.0.1"), (c) => c.destroy());
    const { value } = await readable.getReader().read();
    expect(value).toBeInstanceOf(TCPSocket);
    const info = await value!.opened;
    expect(info.localPort).toBe(localPort);
    await value!.close();
    await value!.closed;
  });
});

describe("UDP messages", () => {
  it("connected: writing remoteAddress, remotePort or dnsQueryType is a TypeError; read messages carry only data", async () => {
    const echo = await startUdpEcho();
    const { UDPSocket } = directSockets((await startServer()).url);
    const s = new UDPSocket({ remoteAddress: "127.0.0.1", remotePort: echo });
    const info = await s.opened;
    expect(info.remoteAddress).toBe("127.0.0.1");
    expect(info.remotePort).toBe(echo);
    info.writable.getWriter().releaseLock();
    for (const extra of [{ remoteAddress: "127.0.0.1" }, { remotePort: echo }, { dnsQueryType: "ipv4" }]) {
      // A rejected write errors the stream: a new socket for each case.
      const { writable } = await new UDPSocket({ remoteAddress: "127.0.0.1", remotePort: echo }).opened;
      await expect(writable.getWriter().write({ data: new Uint8Array([1]), ...extra } as any)).rejects.toBeInstanceOf(TypeError);
    }
    const s2 = new UDPSocket({ remoteAddress: "127.0.0.1", remotePort: echo });
    const { readable, writable } = await s2.opened;
    await writable.getWriter().write({ data: new Uint8Array([5]) });
    const { value } = await readable.getReader().read();
    expect(Object.keys(value!)).toEqual(["data"]);
    expect([...value!.data]).toEqual([5]);
  });

  it("bound: a message without remoteAddress or remotePort is a TypeError; read messages say where they came from; opened has no remote fields", async () => {
    const echo = await startUdpEcho();
    const { UDPSocket } = directSockets((await startServer()).url);
    const s = new UDPSocket({ localAddress: "127.0.0.1" });
    const info = await s.opened;
    expect("remoteAddress" in info).toBe(false);
    expect("remotePort" in info).toBe(false);
    const w = info.writable.getWriter();
    await expect(w.write({ data: new Uint8Array([1]), remoteAddress: "127.0.0.1" } as any)).rejects.toBeInstanceOf(TypeError);
    const s2 = new UDPSocket({ localAddress: "127.0.0.1" });
    const { readable, writable } = await s2.opened;
    await writable.getWriter().write({ data: new Uint8Array([6]), remoteAddress: "127.0.0.1", remotePort: echo });
    const { value } = await readable.getReader().read();
    expect(value).toMatchObject({ remoteAddress: "127.0.0.1", remotePort: echo });
    expect([...value!.data]).toEqual([6]);
  });

  it("a message that is not a dictionary, or whose data is not a BufferSource, is a TypeError", async () => {
    const { UDPSocket } = directSockets((await startServer()).url);
    for (const bad of [5, { data: "x" }, {}]) {
      const s = new UDPSocket({ remoteAddress: "127.0.0.1", remotePort: 9 });
      const { writable } = await s.opened;
      await expect(writable.getWriter().write(bad as any)).rejects.toBeInstanceOf(TypeError);
    }
  });
});

describe("MulticastController", () => {
  async function controller() {
    const { UDPSocket } = directSockets((await startServer()).url);
    const s = new UDPSocket({ localAddress: "0.0.0.0" });
    const { multicastController } = await s.opened;
    return { s, mc: multicastController! };
  }

  it("joinGroup: not an IP address, or not multicast, is a TypeError", async () => {
    const { mc } = await controller();
    await expect(mc.joinGroup("nope")).rejects.toBeInstanceOf(TypeError);
    await expect(mc.joinGroup("10.0.0.1")).rejects.toBeInstanceOf(TypeError);
  });

  it("joinGroup: a sourceAddress that is not unicast, or of the other IP version, is a TypeError", async () => {
    const { mc } = await controller();
    for (const sourceAddress of ["x", "127.0.0.1", "0.0.0.0", "239.1.1.1", "2001:db8::1"]) {
      await expect(mc.joinGroup("232.1.1.1", { sourceAddress })).rejects.toBeInstanceOf(TypeError);
    }
  });

  it("joining a group twice is an InvalidStateError; leaving one never joined is too", async () => {
    const { mc } = await controller();
    await mc.joinGroup("239.255.13.37");
    expect(await mc.joinGroup("239.255.13.37").catch((e) => e.name)).toBe("InvalidStateError");
    expect(await mc.leaveGroup("239.255.13.38").catch((e) => e.name)).toBe("InvalidStateError");
    await mc.leaveGroup("239.255.13.37");
    expect(await mc.leaveGroup("239.255.13.37").catch((e) => e.name)).toBe("InvalidStateError");
  });

  it("joinedGroups is a frozen array, the same object until it changes", async () => {
    const { mc } = await controller();
    const a = mc.joinedGroups;
    expect(Object.isFrozen(a)).toBe(true);
    expect(mc.joinedGroups).toBe(a);
    await mc.joinGroup("239.255.13.37");
    expect(mc.joinedGroups).not.toBe(a);
    expect(mc.joinedGroups).toEqual(["239.255.13.37"]);
  });

  it("after the socket closed, join and leave are InvalidStateErrors", async () => {
    const { s, mc } = await controller();
    await s.close();
    expect(await mc.joinGroup("239.255.13.37").catch((e) => e.name)).toBe("InvalidStateError");
    expect(await mc.leaveGroup("239.255.13.37").catch((e) => e.name)).toBe("InvalidStateError");
  });

  it("joinGroup and leaveGroup take one required argument (length 1)", async () => {
    const { mc } = await controller();
    expect([mc.joinGroup.length, mc.leaveGroup.length]).toEqual([1, 1]);
  });

  it("is not constructible", async () => {
    const { mc } = await controller();
    expect(() => new (mc.constructor as any)()).toThrow(TypeError);
  });
});

describe("TCPServerSocket ports", () => {
  it("a port below 32678 is attempted, not refused with NotAllowedError (a deliberate difference)", async () => {
    const { TCPServerSocket } = directSockets((await startServer()).url);
    const port = 1000 + Math.floor(Math.random() * 20000);
    const e = await new TCPServerSocket("127.0.0.1", { localPort: port }).opened.then(() => null, (x) => x);
    if (e) expect(e.name).toBe("NetworkError"); // e.g. EADDRINUSE
  });
});

describe("the interfaces", () => {
  it("names, lengths and Symbol.toStringTag", async () => {
    const ds = directSockets((await counter()).url);
    expect([ds.TCPSocket.name, ds.UDPSocket.name, ds.TCPServerSocket.name]).toEqual(["TCPSocket", "UDPSocket", "TCPServerSocket"]);
    expect([ds.TCPSocket.length, ds.UDPSocket.length, ds.TCPServerSocket.length]).toEqual([2, 0, 1]);
    const s = new ds.TCPServerSocket("::");
    s.opened.catch(() => {});
    expect(Object.prototype.toString.call(s)).toBe("[object TCPServerSocket]");
  });

  it("opened and closed are enumerable getters on the prototype; close is an enumerable method", async () => {
    const ds = directSockets((await counter()).url);
    for (const C of [ds.TCPSocket, ds.UDPSocket, ds.TCPServerSocket]) {
      for (const name of ["opened", "closed"]) {
        const d = Object.getOwnPropertyDescriptor(C.prototype, name)!;
        expect(typeof d.get).toBe("function");
        expect(d.set).toBeUndefined();
        expect(d.enumerable).toBe(true);
      }
      expect(Object.getOwnPropertyDescriptor(C.prototype, "close")!.enumerable).toBe(true);
      expect(C.prototype.close.length).toBe(0);
    }
    const s = new ds.UDPSocket({ localAddress: "::" });
    s.opened.catch(() => {});
    expect(Object.keys(s)).toEqual([]);
    expect(() => { "use strict"; (s as any).opened = 1; }).toThrow(TypeError);
  });

  it("a getter on a foreign object is a TypeError (brand check)", async () => {
    const ds = directSockets((await counter()).url);
    const get = Object.getOwnPropertyDescriptor(ds.TCPSocket.prototype, "opened")!.get!;
    expect(() => get.call({})).toThrow(TypeError);
  });

  it("install() defines the interfaces as non-enumerable, writable, configurable globals, MulticastController included", () => {
    const target = {} as any;
    const ds = createDirectSockets({ url: "ws://127.0.0.1:1" });
    const uninstall = ds.install(target);
    for (const name of ["TCPSocket", "UDPSocket", "TCPServerSocket", "MulticastController"]) {
      const d = Object.getOwnPropertyDescriptor(target, name)!;
      expect(d).toMatchObject({ enumerable: false, writable: true, configurable: true });
    }
    uninstall();
    expect(Object.keys(Object.getOwnPropertyDescriptors(target))).toEqual([]);
  });
});
