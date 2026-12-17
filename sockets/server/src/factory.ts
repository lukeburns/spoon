import { RpcTarget } from "capnweb";
import { connectTcp } from "./tcp.js";
import { openUdp } from "./udp.js";
import { listenTcp } from "./server-socket.js";
import { networkError } from "./overlay.js";
import { policyDenied, type SocketContext, type SocketOperation, type SocketPolicy } from "./policy.js";
import type { Placement, Who } from "./overlay.js";
import type { TCPSocketOptions, UDPSocketOptions, TCPServerSocketOptions } from "@sockets/protocol";

type Handle = { [Symbol.dispose](): void; getClosed(): Promise<void> };

export class SocketFactory extends RpcTarget {
  #policy: SocketPolicy;
  #ctx: SocketContext;
  #place?: Placement;
  #handles = new Set<Handle>();

  // `place`: overlay mode, every socket bound to an address of the page.
  constructor(policy: SocketPolicy, ctx: SocketContext, place?: Placement) {
    super();
    this.#policy = policy;
    this.#ctx = ctx;
    this.#place = place;
  }

  ping(): string {
    return "pong";
  }

  async #authorize(op: SocketOperation): Promise<void> {
    if (!(await this.#policy(op, this.#ctx))) throw policyDenied(op);
  }

  /** A new address for this site, as text, and the secret to show for it later. */
  generate(): Promise<{ address: string; secret: string }> {
    if (!this.#place) throw networkError("EOPNOTSUPP", "this helper gives out no addresses");
    return this.#place.generate();
  }

  /** The secret of the address `::` is for this page, to have it again; null for any other. */
  secretOf(address: string): string | null { return this.#place?.secretOf(address) ?? null; }

  /** The secret of an address this site had before, shown ahead of binding to it. */
  adopt(address: string, secret: string): void { this.#place?.adopt(address, secret); }

  // Overlay mode: each socket counts as one at its address, until it closes; and
  // is closed when the page's connection goes.
  #track<T extends Handle>(handle: T, who?: Who): T {
    if (!this.#place || !who) return handle;
    this.#handles.add(handle);
    const done = this.#place.use(who);
    const gone = () => { this.#handles.delete(handle); done(); };
    handle.getClosed().then(gone, gone);
    return handle;
  }

  /** The page's connection is gone: close everything it opened. */
  dispose(): void {
    for (const h of [...this.#handles]) { try { h[Symbol.dispose](); } catch { /* closed */ } }
    this.#place?.end();
  }

  async connectTCP(remoteAddress: string, remotePort: number, options?: TCPSocketOptions) {
    const local = this.#place?.local();
    local?.catch(() => {});
    await this.#authorize({ type: "connect-tcp", host: remoteAddress, port: remotePort });
    if (this.#place && !(await this.#place.overlay.reachable("tcp", remoteAddress, remotePort))) {
      throw networkError("ECONNREFUSED", "connect ECONNREFUSED " + remoteAddress + ":" + remotePort);
    }
    const at = await local;
    return this.#track(connectTcp(remoteAddress, remotePort, options, at?.address), at?.who);
  }

  async openUDP(options?: UDPSocketOptions) {
    let o = options ?? {};
    const place = this.#place;
    const bound = !(o.remoteAddress !== undefined && o.remotePort !== undefined);
    let who: Who | undefined;
    if (place) {
      if (bound && o.localAddress === undefined) throw new TypeError("UDPSocket requires either remoteAddress+remotePort (connected) or localAddress (bound)");
      const at = await place.local(o.localAddress);
      who = at.who;
      o = { ...o, localAddress: at.address };
    }
    await this.#authorize({
      type: "open-udp",
      remoteAddress: o.remoteAddress,
      remotePort: o.remotePort,
      localAddress: o.localAddress,
      localPort: o.localPort,
    });
    const overlay = place && {
      bound,
      iface: place.iface(o.localAddress!),
      join: (group: string) => place.join(who!, group),
      reachable: (host: string, port: number) => place.overlay.reachable("udp", host, port),
      heardHere: (port: number) => place.overlay.heardHere(port),
      socketAt: (address: string, port: number) => place.overlay.socketAt(address, port),
    };
    return this.#track(openUdp(o, this.#policy, this.#ctx, overlay), who);
  }

  async listenTCP(localAddress: string, options?: TCPServerSocketOptions) {
    const place = this.#place;
    const at = await place?.local(localAddress);
    if (at) localAddress = at.address;
    await this.#authorize({ type: "listen-tcp", localAddress, localPort: options?.localPort });
    return this.#track(listenTcp(localAddress, options), at?.who);
  }
}
