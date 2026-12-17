import { RpcTarget } from "capnweb";
import { createServer, type Server } from "node:net";
import { mapNodeError, type TCPServerSocketOptions, type TCPServerSocketOpenInfo } from "@sockets/protocol";
import { TcpSocketHandle } from "./tcp.js";

export class TcpServerHandle extends RpcTarget {
  #server: Server;
  #opened: Promise<TCPServerSocketOpenInfo>;
  #closed: Promise<void>;
  #closeResolve!: () => void;
  #pending: TcpSocketHandle[] = [];
  #waiters: ((h: TcpSocketHandle | null) => void)[] = [];
  #isClosed = false;

  constructor(localAddress: string, options: TCPServerSocketOptions = {}) {
    super();
    this.#server = createServer({ allowHalfOpen: options.halfOpen === true }, (socket) => {
      const handle = new TcpSocketHandle(socket, Promise.resolve(), options.halfOpen === true);
      const waiter = this.#waiters.shift();
      if (waiter) waiter(handle);
      else this.#pending.push(handle);
    });

    this.#closed = new Promise<void>((resolve, reject) => {
      this.#closeResolve = resolve;
      this.#server.once("error", (e) => reject(mapNodeError(e as NodeJS.ErrnoException)));
    });
    this.#closed.catch(() => {});

    this.#opened = new Promise<TCPServerSocketOpenInfo>((resolve, reject) => {
      this.#server.once("error", (e) => reject(mapNodeError(e as NodeJS.ErrnoException)));
      this.#server.listen({ port: options.localPort ?? 0, host: localAddress, backlog: options.backlog, ipv6Only: options.ipv6Only }, () => {
        const addr = this.#server.address();
        if (typeof addr !== "object" || !addr) return;
        resolve({ localAddress: addr.address, localPort: addr.port });
      });
    });
    this.#opened.catch(() => {}); // the page may go before it asks; whoever asks still hears
  }

  getOpened(): Promise<TCPServerSocketOpenInfo> { return this.#opened; }
  getClosed(): Promise<void> { return this.#closed; }

  async accept(): Promise<TcpSocketHandle | null> {
    const queued = this.#pending.shift();
    if (queued) return queued;
    if (this.#isClosed) return null;
    const handle = await new Promise<TcpSocketHandle | null>((res) => this.#waiters.push(res));
    return handle;
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    for (const w of this.#waiters.splice(0)) w(null);
    for (const h of this.#pending.splice(0)) h[Symbol.dispose]();
    this.#server.close(() => this.#closeResolve());
  }

  [Symbol.dispose](): void {
    this.#isClosed = true;
    for (const w of this.#waiters.splice(0)) w(null);
    for (const h of this.#pending.splice(0)) h[Symbol.dispose]();
    this.#server.close(() => this.#closeResolve());
  }
}

export function listenTcp(localAddress: string, options?: TCPServerSocketOptions): TcpServerHandle {
  return new TcpServerHandle(localAddress, options);
}
