// UDPSocket and MulticastController, after
// https://wicg.github.io/direct-sockets/#udpsocket-interface and #multicastcontroller-interface
import type { Addresses } from "./addresses.js";
import type { Connection } from "./connection.js";
import type { UDPSocketOptions, UDPMessage, MulticastControllerHandle } from "@sockets/protocol";
import { fromWire, invalidState } from "./errors.js";
import { Lifecycle, type WireHandle } from "./lifecycle.js";
import type { UDPOutgoingMessage, UDPSocketPageOpenInfo, PageMulticastController, MulticastMembership } from "./types.js";
import {
  addressKey, asInterface, copyBufferSource, enforceOctet, enforceUnsignedLong, enforceUnsignedShort, isIP, isIPv4, isLoopback,
  isMulticast, isUnspecified, readDictionary, toBoolean, toDictionary, toDOMString, toEnum, toUnsignedShort,
} from "./webidl.js";

const DNS = ["ipv4", "ipv6"] as const;

function udpOptions(options: unknown): UDPSocketOptions {
  return readDictionary<Required<UDPSocketOptions>>(toDictionary(options, "UDPSocketOptions"), {
    dnsQueryType: (v) => toEnum(v, DNS, "dnsQueryType"),
    ipv6Only: toBoolean,
    localAddress: toDOMString,
    localPort: (v) => enforceUnsignedShort(v, "localPort"),
    multicastAllowAddressSharing: toBoolean,
    multicastLoopback: toBoolean,
    multicastTimeToLive: (v) => enforceOctet(v, "multicastTimeToLive"),
    receiveBufferSize: (v) => enforceUnsignedLong(v, "receiveBufferSize"),
    remoteAddress: toDOMString,
    remotePort: (v) => enforceUnsignedShort(v, "remotePort"),
    sendBufferSize: (v) => enforceUnsignedLong(v, "sendBufferSize"),
  });
}

/** The constructor's checks, in the spec's order. Returns the mode. */
function udpMode(o: UDPSocketOptions): "connected" | "bound" {
  let mode: "connected" | "bound" | undefined;
  if ((o.remoteAddress === undefined) !== (o.remotePort === undefined)) throw new TypeError("remoteAddress and remotePort go together");
  if (o.remoteAddress !== undefined) mode = "connected";
  if (o.localPort === 0 || (o.localPort !== undefined && o.localAddress === undefined)) throw new TypeError("localPort must not be 0, and needs localAddress");
  if (o.localAddress !== undefined) {
    if (mode === "connected") throw new TypeError("localAddress cannot be given with remoteAddress and remotePort");
    if (!isIP(o.localAddress)) throw new TypeError("localAddress is not a valid IP address");
    mode = "bound";
  }
  if (!mode) throw new TypeError("UDPSocket needs remoteAddress and remotePort (connected), or localAddress (bound)");
  if (o.dnsQueryType !== undefined && mode === "bound") throw new TypeError("dnsQueryType is only for connected mode");
  if (o.ipv6Only !== undefined) {
    if (mode === "connected") throw new TypeError("ipv6Only is only for bound mode");
    if (!isUnspecified(o.localAddress!) || isIPv4(o.localAddress!)) throw new TypeError("ipv6Only needs localAddress ::");
  }
  if (o.sendBufferSize === 0) throw new TypeError("sendBufferSize must not be 0");
  if (o.receiveBufferSize === 0) throw new TypeError("receiveBufferSize must not be 0");
  return mode;
}

/** A UDPMessage written by the page, as the IDL converts it, checked for the mode. */
function outgoing(chunk: unknown, mode: "connected" | "bound"): UDPMessage {
  const d = toDictionary(chunk, "UDPMessage");
  const m = readDictionary<{ data: unknown; dnsQueryType: string; remoteAddress: string; remotePort: number }>(d, {
    data: (v) => v,
    dnsQueryType: (v) => toEnum(v, DNS, "dnsQueryType"),
    remoteAddress: toDOMString,
    remotePort: toUnsignedShort,
  });
  if (m.data === undefined) throw new TypeError("UDPMessage needs data");
  const data = copyBufferSource(m.data, "data");
  if (mode === "connected") {
    if (m.remoteAddress !== undefined || m.remotePort !== undefined || m.dnsQueryType !== undefined) {
      throw new TypeError("a connected UDPSocket sends to its remote: remoteAddress, remotePort and dnsQueryType are not allowed");
    }
    return { data };
  }
  if (m.remoteAddress === undefined || m.remotePort === undefined) throw new TypeError("a bound UDPSocket needs remoteAddress and remotePort on each message");
  return { data, remoteAddress: m.remoteAddress, remotePort: m.remotePort };
}

const ILLEGAL = Symbol("illegal");
let mcToken: symbol | undefined;

/** One membership: an any-source group (no source), or source-specific. */
interface Membership { groupAddress: string; sourceAddress?: string; key: string }

export class MulticastController implements PageMulticastController {
  #handle!: MulticastControllerHandle;
  #ending!: () => boolean;
  #joined: Membership[] = [];
  #busy = new Set<string>();
  #view: readonly (string | MulticastMembership)[] = Object.freeze([]);

  constructor() {
    if (mcToken !== ILLEGAL) throw new TypeError("Illegal constructor");
    mcToken = undefined;
  }

  static _make(handle: MulticastControllerHandle, ending: () => boolean): MulticastController {
    mcToken = ILLEGAL;
    const mc = new MulticastController();
    mc.#handle = handle;
    mc.#ending = ending;
    return mc;
  }

  get joinedGroups(): readonly (string | MulticastMembership)[] { return this.#view; }

  #refresh(): void {
    this.#view = Object.freeze(this.#joined.map((m) => (m.sourceAddress === undefined ? m.groupAddress : Object.freeze({ groupAddress: m.groupAddress, sourceAddress: m.sourceAddress }))));
  }

  async joinGroup(groupAddress: string, options: { sourceAddress?: string } | undefined = undefined): Promise<void> {
    if (!(this instanceof MulticastController) || !this.#handle) throw new TypeError("Illegal invocation");
    if (arguments.length < 1) throw new TypeError("joinGroup: 1 argument required");
    const group = toDOMString(groupAddress);
    const { sourceAddress: source } = readDictionary<{ sourceAddress: string }>(toDictionary(options, "MulticastGroupOptions"), { sourceAddress: toDOMString });
    if (!isIP(group)) throw new TypeError(group + " is not a valid IP address");
    if (!isMulticast(group)) throw new TypeError(group + " is not a multicast address");
    if (source !== undefined) {
      if (!isIP(source)) throw new TypeError(source + " is not a valid IP address");
      if (isMulticast(source) || isLoopback(source) || isUnspecified(source)) throw new TypeError("sourceAddress must be a unicast address");
      if (isIPv4(source) !== isIPv4(group)) throw new TypeError("sourceAddress and groupAddress must be the same IP version");
    }
    const key = addressKey(group) + "/" + (source === undefined ? "" : addressKey(source));
    if (this.#busy.has(key) || this.#joined.some((m) => m.key === key)) throw invalidState("already joined, or joining, " + group);
    if (this.#ending()) throw invalidState("the socket is closed");
    this.#busy.add(key);
    try {
      await this.#handle.joinGroup(group, source === undefined ? undefined : { sourceAddress: source });
    } catch (e) { throw fromWire(e); } finally { this.#busy.delete(key); }
    this.#joined.push({ groupAddress: group, sourceAddress: source, key });
    this.#refresh();
  }

  async leaveGroup(groupAddress: string, options: { sourceAddress?: string } | undefined = undefined): Promise<void> {
    if (!(this instanceof MulticastController) || !this.#handle) throw new TypeError("Illegal invocation");
    if (arguments.length < 1) throw new TypeError("leaveGroup: 1 argument required");
    const group = toDOMString(groupAddress);
    const { sourceAddress: source } = readDictionary<{ sourceAddress: string }>(toDictionary(options, "MulticastGroupOptions"), { sourceAddress: toDOMString });
    if (!isIP(group)) throw new TypeError(group + " is not a valid IP address");
    if (source !== undefined && !isIP(source)) throw new TypeError(source + " is not a valid IP address");
    const key = addressKey(group) + "/" + (source === undefined ? "" : addressKey(source));
    if (this.#busy.has(key) || !this.#joined.some((m) => m.key === key)) throw invalidState("not in " + group + (source ? ", source " + source : ""));
    if (this.#ending()) throw invalidState("the socket is closed");
    this.#busy.add(key);
    try {
      await this.#handle.leaveGroup(group, source === undefined ? undefined : { sourceAddress: source });
    } catch (e) { throw fromWire(e); } finally { this.#busy.delete(key); }
    this.#joined = this.#joined.filter((m) => m.key !== key);
    this.#refresh();
  }
}
asInterface(MulticastController, "MulticastController", 0);
Object.defineProperty(MulticastController, "_make", { enumerable: false });

interface UdpWire extends WireHandle {
  getOpened(): Promise<{
    readable: ReadableStream<UDPMessage>; writable: WritableStream<UDPMessage>;
    remoteAddress?: string; remotePort?: number; localAddress: string; localPort: number;
    multicastController?: MulticastControllerHandle;
  }>;
}

export function makeUdpSocket(connection: () => Connection, addresses: Addresses) {
  class UDPSocket {
    #life = new Lifecycle(true);
    #opened: Promise<UDPSocketPageOpenInfo>;
    #streams?: { readable: ReadableStream; writable: WritableStream };

    /** Not in the spec: a new address for this site, to bind to now or on a later visit. */
    static generate(): Promise<string> { return addresses.generate(); }

    constructor(options?: UDPSocketOptions) {
      const o = udpOptions(options);
      const mode = udpMode(o);
      const c = connection();
      addresses.show(c, o.localAddress);
      const handle = c.factory.openUDP(o) as unknown as UdpWire;
      const life = this.#life;
      const net = (e: unknown) => fromWire(c.failure(e));
      this.#opened = (async (): Promise<UDPSocketPageOpenInfo> => {
        const info = await handle.getOpened();
        if (o.localAddress !== undefined && isUnspecified(o.localAddress)) await addresses.keep(c, info.localAddress);
        const wireReader = info.readable.getReader();
        let cancelled = false;
        const wireWriter = info.writable.getWriter();
        wireWriter.closed.catch(() => {});
        let rc!: ReadableStreamDefaultController<UDPMessage>;
        let wc!: WritableStreamDefaultController;
        const readable = new ReadableStream<UDPMessage>({
          start(ctl) { rc = ctl; },
          async pull(ctl) {
            let r: ReadableStreamReadResult<UDPMessage>;
            try { r = await wireReader.read(); } catch (e) { if (!cancelled) life.fail(net(e)); return; }
            if (life.settled) return;
            if (r.done) { ctl.close(); life.readableDone(); return; }
            const data = new Uint8Array(r.value.data);
            // Connected mode: the data only. Bound mode: where it came from, too.
            ctl.enqueue(mode === "connected" ? { data } : { data, remoteAddress: r.value.remoteAddress, remotePort: r.value.remotePort });
          },
          cancel() {
            cancelled = true;
      try { wireReader.releaseLock(); } catch { /* a read is pending */ }
            life.readableDone();
          },
        });
        const writable = new WritableStream<UDPOutgoingMessage>({
          start(ctl) { wc = ctl; },
          async write(chunk) {
            let m: UDPMessage;
            try { m = outgoing(chunk, mode); } catch (e) { life.writableDone(e); throw e; }
            try { await wireWriter.write(m); } catch (e) { const err = net(e); life.fail(err); throw err; }
          },
          close() { life.writableDone(); },
          abort() { life.writableDone(); },
        });
        this.#streams = { readable, writable };
        life.open(handle, [(e) => { try { rc.error(e); } catch { /* closed */ } try { wc.error(e); } catch { /* closed */ } }]);
        const out: UDPSocketPageOpenInfo = { readable, writable, localAddress: info.localAddress, localPort: info.localPort };
        if (mode === "connected") { out.remoteAddress = info.remoteAddress; out.remotePort = info.remotePort; }
        if (mode === "bound" && info.multicastController) out.multicastController = MulticastController._make(info.multicastController, () => life.ending);
        return out;
      })().catch((e) => {
        const err = net(e);
        life.failOpen(err);
        throw err;
      });
      handle.getClosed().then(() => {}, (e) => { if (life.state === "open") life.fail(net(e)); });
    }

    get opened(): Promise<UDPSocketPageOpenInfo> { return this.#opened; }
    get closed(): Promise<void> { return this.#life.closed; }
    close(): Promise<void> {
      const s = this.#streams;
      return this.#life.close(
        () => !!s && (s.readable.locked || s.writable.locked),
        () => { s!.readable.cancel().catch(() => {}); s!.writable.abort().catch(() => {}); },
      );
    }
  }
  asInterface(UDPSocket, "UDPSocket", 0);
  return UDPSocket;
}
