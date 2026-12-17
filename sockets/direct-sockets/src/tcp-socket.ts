// TCPSocket, after https://wicg.github.io/direct-sockets/#tcpsocket-interface
import type { Connection } from "./connection.js";
import type { TCPSocketOptions } from "@sockets/protocol";
import { fromWire } from "./errors.js";
import { Lifecycle, type WireHandle } from "./lifecycle.js";
import type { TCPSocketPageOpenInfo } from "./types.js";
import {
  asInterface, copyBufferSource, enforceUnsignedLong, readDictionary, toBoolean, toDictionary, toDOMString, toEnum, toUnsignedShort,
} from "./webidl.js";

const DNS = ["ipv4", "ipv6"] as const;

/** The options as the IDL converts them. */
export function tcpOptions(options: unknown): TCPSocketOptions {
  return readDictionary<Required<Omit<TCPSocketOptions, "halfOpen">>>(toDictionary(options, "TCPSocketOptions"), {
    dnsQueryType: (v) => toEnum(v, DNS, "dnsQueryType"),
    keepAliveDelay: (v) => enforceUnsignedLong(v, "keepAliveDelay"),
    noDelay: toBoolean,
    receiveBufferSize: (v) => enforceUnsignedLong(v, "receiveBufferSize"),
    sendBufferSize: (v) => enforceUnsignedLong(v, "sendBufferSize"),
  });
}

/** What the helper's side of a TCP socket looks like over Cap'n Web. */
export interface TcpWire extends WireHandle {
  getOpened(): Promise<{
    readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>;
    remoteAddress: string; remotePort: number; localAddress: string; localPort: number;
  }>;
}

/** A byte stream if this engine has them, else a plain one (docs/conformance.md). */
function readableFor(source: Record<string, unknown>): ReadableStream<Uint8Array> {
  try {
    return new ReadableStream({ ...source, type: "bytes" } as UnderlyingByteSource) as ReadableStream<Uint8Array>;
  } catch {
    return new ReadableStream<Uint8Array>(source as UnderlyingDefaultSource<Uint8Array>);
  }
}

/**
 * The page's two streams over the helper's: bytes copied in and out, the helper's
 * failures as NetworkErrors, and the lifecycle told when each stream is done.
 */
function tcpStreams(life: Lifecycle, wire: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }, failure: (e: unknown) => unknown) {
  const wireReader = wire.readable.getReader();
  let cancelled = false;
  const wireWriter = wire.writable.getWriter();
  wireWriter.closed.catch(() => {});
  let rc!: ReadableStreamController<Uint8Array>;
  let wc!: WritableStreamDefaultController;
  const net = (e: unknown) => fromWire(failure(e));

  const readable = readableFor({
    start(c: ReadableStreamController<Uint8Array>) { rc = c; },
    async pull(c: ReadableStreamController<Uint8Array>) {
      for (;;) {
        let r: ReadableStreamReadResult<Uint8Array>;
        try { r = await wireReader.read(); } catch (e) { if (!cancelled) life.fail(net(e)); return; }
        if (life.settled) return;
        if (r.done) {
          c.close();
          (c as ReadableByteStreamController).byobRequest?.respond(0);
          life.readableDone();
          return;
        }
        if (r.value.byteLength === 0) continue;
        c.enqueue(new Uint8Array(r.value)); // a copy: enqueue on a byte stream takes the buffer
        return;
      }
    },
    cancel() {
      // Not passed on: the helper's side ends with the socket, when the writable is done too.
      cancelled = true;
      try { wireReader.releaseLock(); } catch { /* a read is pending; it is dropped */ }
      life.readableDone();
    },
  });

  const writable = new WritableStream<BufferSource>({
    start(c) { wc = c; },
    async write(chunk) {
      let bytes: Uint8Array;
      try { bytes = copyBufferSource(chunk, "chunk"); } catch (e) { life.writableDone(e); throw e; }
      try { await wireWriter.write(bytes); } catch (e) { const err = net(e); life.fail(err); throw err; }
    },
    async close() {
      // Shut down for writing: the peer reads the end; this side can still read.
      await wireWriter.close().catch(() => {});
      life.writableDone();
    },
    abort() {
      wireWriter.close().catch(() => {});
      life.writableDone();
    },
  });

  const errorStreams = (e: unknown) => {
    try { rc.error(e); } catch { /* closed */ }
    try { wc.error(e); } catch { /* closed */ }
  };
  return { readable, writable, errorStreams };
}

/** A TCPSocket's state, from the helper's handle: shared by connect and accept. */
function begin(handle: TcpWire, c: Connection) {
  const life = new Lifecycle(true);
  let streams: { readable: ReadableStream<Uint8Array>; writable: WritableStream<BufferSource> } | undefined;
  const opened = (async (): Promise<TCPSocketPageOpenInfo> => {
    const info = await handle.getOpened();
    const s = tcpStreams(life, info, (e) => c.failure(e));
    streams = s;
    life.open(handle, [s.errorStreams]);
    return {
      readable: s.readable, writable: s.writable,
      remoteAddress: info.remoteAddress, remotePort: info.remotePort,
      localAddress: info.localAddress, localPort: info.localPort,
    };
  })().catch((e) => {
    const err = fromWire(c.failure(e));
    life.failOpen(err);
    throw err;
  });
  // The helper's socket failing (or the connection to the helper going) fails this
  // one. Its ending well is left to the streams: they may still hold data to read.
  handle.getClosed().then(
    () => {},
    (e) => { if (life.state === "open") life.fail(fromWire(c.failure(e))); },
  );
  return {
    opened,
    life,
    close: () => life.close(
      () => !!streams && (streams.readable.locked || streams.writable.locked),
      () => {
        streams!.readable.cancel().catch(() => {});
        streams!.writable.abort().catch(() => {});
      },
    ),
  };
}

type State = ReturnType<typeof begin>;

export function makeTcpSocket(connection: () => Connection) {
  // Set while an accepted connection is being made into a TCPSocket (see adopt).
  let adopting: { handle: TcpWire; c: Connection } | undefined;

  class TCPSocket {
    #s: State;

    constructor(remoteAddress: string, remotePort: number, options?: TCPSocketOptions) {
      if (adopting) {
        const a = adopting;
        adopting = undefined;
        this.#s = begin(a.handle, a.c);
        return;
      }
      if (arguments.length < 2) throw new TypeError("TCPSocket: 2 arguments required, but only " + arguments.length + " present");
      const address = toDOMString(remoteAddress);
      const port = toUnsignedShort(remotePort);
      const o = tcpOptions(options);
      if (o.keepAliveDelay !== undefined && o.keepAliveDelay < 1000) throw new TypeError("keepAliveDelay must be at least 1000");
      if (o.sendBufferSize === 0) throw new TypeError("sendBufferSize must not be 0");
      if (o.receiveBufferSize === 0) throw new TypeError("receiveBufferSize must not be 0");
      const c = connection();
      // halfOpen: a newer helper keeps this side writable after the peer's FIN, as
      // the spec has it; an older one ignores it.
      const handle = c.factory.connectTCP(address, port, { ...o, halfOpen: true }) as unknown as TcpWire;
      this.#s = begin(handle, c);
    }

    get opened(): Promise<TCPSocketPageOpenInfo> { return this.#s.opened; }
    get closed(): Promise<void> { return this.#s.life.closed; }
    close(): Promise<void> {
      try { return this.#s.close(); } catch (e) { return Promise.reject(e); }
    }
  }
  asInterface(TCPSocket, "TCPSocket", 2);

  /** An accepted connection as a TCPSocket (the spec: "a new TCPSocket accepted by the operating system"). */
  const adopt = (handle: TcpWire, c: Connection): TCPSocket => {
    adopting = { handle, c };
    try { return new TCPSocket("", 0); } finally { adopting = undefined; }
  };
  return { TCPSocket, adopt };
}
