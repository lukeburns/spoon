// TCPServerSocket, after https://wicg.github.io/direct-sockets/#tcpserversocket-interface
import type { Addresses } from "./addresses.js";
import type { Connection } from "./connection.js";
import type { TCPServerSocketOptions } from "@sockets/protocol";
import { fromWire } from "./errors.js";
import { Lifecycle, type WireHandle } from "./lifecycle.js";
import type { TcpWire } from "./tcp-socket.js";
import { asInterface, enforceUnsignedLong, enforceUnsignedShort, isIP, isIPv4, isUnspecified, readDictionary, toBoolean, toDictionary, toDOMString } from "./webidl.js";

interface ServerWire extends WireHandle {
  getOpened(): Promise<{ localAddress: string; localPort: number }>;
  accept(): Promise<TcpWire | null>;
}

export function makeTcpServerSocket<S>(connection: () => Connection, adopt: (handle: TcpWire, c: Connection) => S, addresses: Addresses) {
  class TCPServerSocket {
    #life = new Lifecycle(false);
    #opened: Promise<{ readable: ReadableStream<S>; localAddress: string; localPort: number }>;
    #readable?: ReadableStream<S>;

    /** Not in the spec: a new address for this site, to bind to now or on a later visit. */
    static generate(): Promise<string> { return addresses.generate(); }

    constructor(localAddress: string, options?: TCPServerSocketOptions) {
      if (arguments.length < 1) throw new TypeError("TCPServerSocket: 1 argument required, but only 0 present");
      const address = toDOMString(localAddress);
      const o = readDictionary<Required<Omit<TCPServerSocketOptions, "halfOpen">>>(toDictionary(options, "TCPServerSocketOptions"), {
        backlog: (v) => enforceUnsignedLong(v, "backlog"),
        ipv6Only: toBoolean,
        localPort: (v) => enforceUnsignedShort(v, "localPort"),
      });
      if (!isIP(address)) throw new TypeError(address + " is not a valid IP address");
      if (o.localPort === 0) throw new TypeError("localPort must not be 0");
      if (o.backlog === 0) throw new TypeError("backlog must not be 0");
      if (o.ipv6Only === true && (!isUnspecified(address) || isIPv4(address))) throw new TypeError("ipv6Only needs localAddress ::");
      // The spec refuses localPort below 32678 with NotAllowedError. Not here, on
      // purpose: each origin has an address of its own (docs/conformance.md).
      const c = connection();
      addresses.show(c, address);
      const handle = c.factory.listenTCP(address, { ...o, halfOpen: true }) as unknown as ServerWire;
      const life = this.#life;
      const net = (e: unknown) => fromWire(c.failure(e));
      this.#opened = (async () => {
        const info = await handle.getOpened();
        if (isUnspecified(address)) await addresses.keep(c, info.localAddress);
        let rc!: ReadableStreamDefaultController<S>;
        const readable = new ReadableStream<S>({
          start(ctl) { rc = ctl; },
          async pull(ctl) {
            let accepted: TcpWire | null;
            try { accepted = await handle.accept(); } catch (e) { life.fail(net(e)); return; }
            if (accepted === null) { try { ctl.close(); } catch { /* cancelled */ } life.readableDone(); return; }
            if (life.ending) { try { (accepted as any)[Symbol.dispose]?.(); } catch { /* gone */ } return; }
            ctl.enqueue(adopt(accepted, c));
          },
          cancel() { life.readableDone(); },
        });
        this.#readable = readable;
        life.open(handle, [(e) => { try { rc.error(e); } catch { /* closed */ } }]);
        return { readable, localAddress: info.localAddress, localPort: info.localPort };
      })().catch((e) => {
        const err = net(e);
        life.failOpen(err);
        throw err;
      });
      handle.getClosed().then(() => {}, (e) => { if (life.state === "open") life.fail(net(e)); });
    }

    get opened() { return this.#opened; }
    get closed(): Promise<void> { return this.#life.closed; }
    close(): Promise<void> {
      const r = this.#readable;
      return this.#life.close(() => !!r && r.locked, () => { r!.cancel().catch(() => {}); });
    }
  }
  asInterface(TCPServerSocket, "TCPServerSocket", 1);
  return TCPServerSocket;
}
