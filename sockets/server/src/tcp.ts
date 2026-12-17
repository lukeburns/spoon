import { RpcTarget } from "capnweb";
import { connect, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { mapNodeError, normalizeTcpOptions, type TCPSocketOptions, type TCPSocketOpenInfo } from "@sockets/protocol";

export class TcpSocketHandle extends RpcTarget {
  #socket: Socket;
  #opened: Promise<TCPSocketOpenInfo>;
  #closed: Promise<void>;

  // `halfOpen` (a newer page): the writable's close() is a shutdown for writing,
  // done when this side's end is sent; Node's Duplex.toWeb would wait for the peer
  // to end its side too.
  constructor(socket: Socket, connectPromise: Promise<void>, halfOpen = false) {
    super();
    this.#socket = socket;

    this.#closed = new Promise<void>((resolve, reject) => {
      let err: Error | undefined;
      socket.once("error", (e) => { err = mapNodeError(e as NodeJS.ErrnoException); });
      socket.once("close", (hadError) => (hadError && err ? reject(err) : resolve()));
    });
    this.#closed.catch(() => {});

    this.#opened = connectPromise.then(() => {
      const web = Duplex.toWeb(socket);
      const readable = web.readable;
      const writable = halfOpen ? shutdownWritable(socket) : web.writable;
      return {
        readable: readable as ReadableStream<Uint8Array>,
        writable: writable as WritableStream<Uint8Array>,
        remoteAddress: socket.remoteAddress ?? "",
        remotePort: socket.remotePort ?? 0,
        localAddress: socket.localAddress ?? "",
        localPort: socket.localPort ?? 0,
      } satisfies TCPSocketOpenInfo;
    });
    this.#opened.catch(() => {}); // the page may go before it asks; whoever asks still hears
  }

  getOpened(): Promise<TCPSocketOpenInfo> { return this.#opened; }
  getClosed(): Promise<void> { return this.#closed; }
  async close(): Promise<void> { this.#socket.destroy(); }
  [Symbol.dispose](): void { if (!this.#socket.destroyed) this.#socket.destroy(); }
}

function shutdownWritable(socket: Socket): WritableStream<Uint8Array> {
  return new WritableStream<Uint8Array>({
    write: (chunk) => new Promise<void>((resolve, reject) => {
      socket.write(chunk, (e) => (e ? reject(mapNodeError(e as NodeJS.ErrnoException)) : resolve()));
    }),
    close: () => new Promise<void>((resolve) => {
      if (socket.writableFinished || socket.destroyed) return resolve();
      socket.once("finish", () => resolve());
      socket.once("close", () => resolve());
      socket.end();
    }),
    abort: () => { socket.destroy(); },
  });
}

// `localAddress`: in overlay mode, the origin's own address, which the connection comes from.
export function connectTcp(remoteAddress: string, remotePort: number, options?: TCPSocketOptions, localAddress?: string): TcpSocketHandle {
  const opts = normalizeTcpOptions(options);
  // dnsQueryType picks the address family a name resolves to; in overlay mode the
  // origin's address is IPv6, and so is everything it reaches.
  const family = localAddress ? 6 : opts.dnsQueryType === "ipv4" ? 4 : opts.dnsQueryType === "ipv6" ? 6 : undefined;
  const socket = connect({
    host: remoteAddress, port: remotePort, noDelay: opts.noDelay, allowHalfOpen: opts.halfOpen === true,
    ...(family ? { family } : {}), ...(localAddress ? { localAddress } : {}),
  });
  if (opts.keepAliveDelay !== undefined) socket.setKeepAlive(true, opts.keepAliveDelay);

  const connectPromise = new Promise<void>((resolve, reject) => {
    const onConnectError = (e: NodeJS.ErrnoException) => reject(mapNodeError(e));
    socket.once("connect", () => { socket.removeListener("error", onConnectError); resolve(); });
    socket.once("error", onConnectError);
  });
  return new TcpSocketHandle(socket, connectPromise, opts.halfOpen === true);
}
