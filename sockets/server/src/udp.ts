import { RpcTarget } from "capnweb";
import { createSocket, type Socket } from "node:dgram";
import { isIPv4, isIPv6 } from "node:net";
import { mapNodeError, normalizeUdpOptions, type UDPSocketOptions, type UDPSocketOpenInfo, type UDPMessage } from "@sockets/protocol";
import { policyDenied, type SocketContext, type SocketOperation, type SocketPolicy } from "./policy.js";

type Release = () => Promise<void>;

/**
 * Overlay mode. The socket is bound to the origin's address (a bound one is thereby
 * reachable on its port, for as long as it lives), and joins a group as that address.
 *
 * A socket bound to a unicast address hears no group datagrams (Linux delivers
 * them only to sockets bound to :: or to the group), and one bound to :: sends
 * from the machine's main address. So each joined group gets a second socket,
 * bound to the group address itself and the same port: it hears that group and
 * no other, which also keeps one origin from hearing another's groups through
 * the kernel. Every send goes out of the first, with the origin's address.
 */
export interface UdpOverlay {
  bound: boolean;
  join(group: string): Promise<Release>;
  iface?: string;
  /** False for a port of this machine that is not open: the datagram goes nowhere. */
  reachable(host: string, port: number): Promise<boolean>;
  /** Whether a group's datagram to this port may be looped back to this machine. */
  heardHere(port: number): Promise<boolean>;
  socketAt(address: string, port: number): () => void;
}

interface Group { socket: Socket; release: Release }

export class MulticastControllerHandle extends RpcTarget {
  #socket: Socket;
  #policy: SocketPolicy;
  #ctx: SocketContext;
  #overlay?: UdpOverlay;
  #deliver: (data: Buffer, rinfo: { address: string; port: number }) => void;
  #groups = new Map<string, Group>();
  constructor(socket: Socket, policy: SocketPolicy, ctx: SocketContext, overlay?: UdpOverlay, deliver: (data: Buffer, rinfo: { address: string; port: number }) => void = () => {}) {
    super();
    this.#socket = socket;
    this.#policy = policy;
    this.#ctx = ctx;
    this.#overlay = overlay;
    this.#deliver = deliver;
  }
  async joinGroup(groupAddress: string, options?: { sourceAddress?: string }): Promise<void> {
    const op: SocketOperation = { type: "join-group", group: groupAddress, sourceAddress: options?.sourceAddress };
    if (!(await this.#policy(op, this.#ctx))) throw policyDenied(op);
    if (this.#overlay) {
      // The overlay's groups are any-source: a source-specific join is refused,
      // not quietly made an any-source one.
      if (options?.sourceAddress !== undefined) throw Object.assign(policyDenied(op), { message: "source-specific membership is not available in overlay mode: " + groupAddress });
      return this.#joinOverlay(groupAddress);
    }
    try {
      if (options?.sourceAddress) this.#socket.addSourceSpecificMembership(options.sourceAddress, groupAddress);
      else this.#socket.addMembership(groupAddress);
    } catch (e) { throw mapNodeError(e as NodeJS.ErrnoException); }
  }
  async #joinOverlay(group: string): Promise<void> {
    const overlay = this.#overlay!;
    if (this.#groups.has(group)) throw Object.assign(new Error("already in " + group), { name: "InvalidStateError", code: "EALREADY" });
    const scope = overlay.iface ? "::%" + overlay.iface : undefined;
    // The daemon is told first, so that the kernel's report of this join is known
    // to be this origin's and does not draw the machine's main address in.
    const release = await overlay.join(group);
    const socket = createSocket({ type: "udp6", reuseAddr: true });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.bind(this.#socket.address().port, group, () => { socket.removeListener("error", reject); resolve(); });
      });
      socket.addMembership(group, scope);
      if (scope) this.#socket.setMulticastInterface(scope);
    } catch (e) {
      try { socket.close(); } catch { /* not open */ }
      await release();
      throw mapNodeError(e as NodeJS.ErrnoException);
    }
    socket.on("message", (data, rinfo) => this.#deliver(data, rinfo));
    socket.on("error", () => {});
    this.#groups.set(group, { socket, release });
  }

  // The kernel leaves first, then the daemon: a report the other way round could
  // reach the daemon after it let go, and draw the main address in.
  async #leaveOverlay(group: string): Promise<void> {
    const g = this.#groups.get(group);
    if (!g) return;
    this.#groups.delete(group);
    await new Promise<void>((resolve) => { try { g.socket.close(() => resolve()); } catch { resolve(); } });
    await g.release();
  }

  /** Overlay mode: the socket closed; leave every group it joined. */
  async leaveAll(): Promise<void> {
    await Promise.all([...this.#groups.keys()].map((g) => this.#leaveOverlay(g)));
  }

  // leaveGroup is unrestricted — dropping membership is never a threat.
  async leaveGroup(groupAddress: string, options?: { sourceAddress?: string }): Promise<void> {
    if (this.#overlay) return this.#leaveOverlay(groupAddress);
    try {
      if (options?.sourceAddress) this.#socket.dropSourceSpecificMembership(options.sourceAddress, groupAddress);
      else this.#socket.dropMembership(groupAddress);
    } catch (e) { throw mapNodeError(e as NodeJS.ErrnoException); }
  }
}

export class UdpSocketHandle extends RpcTarget {
  #socket: Socket;
  #opened: Promise<UDPSocketOpenInfo>;
  #closed: Promise<void>;
  #closeResolve!: () => void;
  #multicast?: MulticastControllerHandle;

  constructor(options: UDPSocketOptions, policy: SocketPolicy, ctx: SocketContext, overlay?: UdpOverlay) {
    super();
    const opts = normalizeUdpOptions(options);
    const connected = opts.remoteAddress !== undefined && opts.remotePort !== undefined;
    // The family: IPv6 in overlay mode; else that of the address given, if it is a
    // literal; else dnsQueryType's; else IPv4.
    const literal = connected ? opts.remoteAddress! : opts.localAddress;
    const type = overlay || opts.ipv6Only || (literal !== undefined && isIPv6(literal)) || (!(literal !== undefined && isIPv4(literal)) && opts.dnsQueryType === "ipv6") ? "udp6" : "udp4";
    this.#socket = createSocket({
      type,
      reuseAddr: opts.multicastAllowAddressSharing,
      ipv6Only: opts.ipv6Only,
      sendBufferSize: opts.sendBufferSize,
      recvBufferSize: opts.receiveBufferSize,
    });

    this.#closed = new Promise<void>((resolve, reject) => {
      this.#closeResolve = resolve;
      this.#socket.once("error", (e) => reject(mapNodeError(e as NodeJS.ErrnoException)));
    });
    this.#closed.catch(() => {});
    this.#socket.on("close", () => {
      this.#closeResolve();
      // Overlay mode: the groups are left with the socket.
      void this.#multicast?.leaveAll();
    });

    let deliver: (data: Buffer, rinfo: { address: string; port: number }) => void = () => {};
    const readable = new ReadableStream<UDPMessage>({
      start: (controller) => {
        deliver = (data, rinfo) => {
          try { controller.enqueue({ data: new Uint8Array(data), remoteAddress: rinfo.address.split("%")[0], remotePort: rinfo.port }); } catch { /* closed */ }
        };
        this.#socket.on("message", (data, rinfo) => deliver(data, rinfo));
        this.#socket.once("close", () => { try { controller.close(); } catch { /* already closed */ } });
      },
    });

    const socket = this.#socket;
    const writable = new WritableStream<UDPMessage>({
      async write(message) {
        // Connected mode is bound to the (already-authorized) remote, so only
        // bound-mode datagrams carry a per-message destination to authorize.
        if (!connected) {
          const op: SocketOperation = { type: "send-udp", host: message.remoteAddress!, port: message.remotePort! };
          if (!(await policy(op, ctx))) throw policyDenied(op);
        }
        if (overlay) {
          const host = connected ? opts.remoteAddress! : message.remoteAddress!;
          const port = connected ? opts.remotePort! : message.remotePort!;
          // Lost, as it would be on the way to a closed port of another machine.
          if (!(await overlay.reachable(host, port))) return;
          // Linux hands a group's datagram to any socket on its port, in the group
          // or not: so it is looped back only if that port is open here.
          // (Writes come one at a time, so this setting is this datagram's.)
          if (/^ff/i.test(host)) socket.setMulticastLoopback(opts.multicastLoopback !== false && (await overlay.heardHere(port)));
        }
        await new Promise<void>((resolve, reject) => {
          const cb = (err: Error | null) => (err ? reject(mapNodeError(err as NodeJS.ErrnoException)) : resolve());
          if (connected) socket.send(message.data, cb);
          else socket.send(message.data, message.remotePort!, message.remoteAddress!, cb);
        });
      },
    });

    this.#opened = new Promise<UDPSocketOpenInfo>((resolve, reject) => {
      const onOpenError = (e: Error) => reject(mapNodeError(e as NodeJS.ErrnoException));
      const finish = () => {
        this.#socket.removeListener("error", onOpenError);
        try {
          if (opts.multicastTimeToLive !== undefined) this.#socket.setMulticastTTL(opts.multicastTimeToLive);
          if (opts.multicastLoopback !== undefined) this.#socket.setMulticastLoopback(opts.multicastLoopback);
        } catch (e) { reject(mapNodeError(e as NodeJS.ErrnoException)); return; }
        const addr = this.#socket.address();
        if (overlay) this.#socket.once("close", overlay.socketAt(addr.address, addr.port));
        const bound = overlay ? overlay.bound : opts.localAddress !== undefined;
        if (bound) this.#multicast = new MulticastControllerHandle(this.#socket, policy, ctx, overlay, (d, r) => deliver(d, r));
        const info = {
          readable, writable,
          remoteAddress: opts.remoteAddress, remotePort: opts.remotePort,
          localAddress: addr.address, localPort: addr.port,
          multicastController: this.#multicast,
        };
        resolve(info);
      };
      const ready = () => {
        if (connected) this.#socket.connect(opts.remotePort!, opts.remoteAddress!, () => finish());
        else finish();
      };
      this.#socket.once("error", onOpenError);
      // Bound mode binds the address and port asked for. Connected mode binds what
      // it was given (overlay mode: the origin's address), else lets the system
      // choose when it connects.
      if (opts.localAddress !== undefined) this.#socket.bind(opts.localPort ?? 0, opts.localAddress, ready);
      else this.#socket.bind(0, ready);
    });
    this.#opened.catch(() => {}); // the page may go before it asks; whoever asks still hears
  }

  getOpened(): Promise<UDPSocketOpenInfo> { return this.#opened; }
  getClosed(): Promise<void> { return this.#closed; }
  async close(): Promise<void> {
    try {
      this.#socket.close(() => this.#closeResolve());
    } catch {
      this.#closeResolve();
    }
  }
  [Symbol.dispose](): void { try { this.#socket.close(); } catch { /* already closed */ } }
}

export function openUdp(options: UDPSocketOptions, policy: SocketPolicy, ctx: SocketContext, overlay?: UdpOverlay): UdpSocketHandle {
  return new UdpSocketHandle(options, policy, ctx, overlay);
}
