// Overlay mode: each page gets an address of its own, a context of the local
// spoon-core daemon, and its sockets are bound to it. It is let go of with the page,
// but has a secret, which the site may keep, and for which it is given the same
// address again. The helper keeps no list: the
// daemon makes an address from its label, and the label is a hash of site and secret.
// A socket listening at that exact address is reachable there: the daemon sees it,
// so nothing need be opened.
//
// The helper holds one session with the daemon: a request kept open
// (POST /api/session). Everything it asks for under that session (a page's
// context, a joined group) the daemon lets go of when that
// connection closes: if this process ends, however it ends, the kernel closes the
// connection and nothing lingers. If the daemon goes, the helper drops every page
// connection (their sockets were bound to addresses that are gone) and starts a
// new session on the next socket operation.
import { request } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import { isOrchidV2 } from "./policy.js";

export interface OverlayOptions {
  /** The daemon's API, e.g. "http://127.0.0.1:7300". */
  core: string;
  /** An address with no sockets is let go of after this long. Default 60 s. */
  idleMs?: number;
  /** This machine's own overlay addresses. Default: read from its interfaces. For tests. */
  ownAddresses?: () => string[];
}

type Release = () => Promise<void>;

/** Addresses one site may have in use at once, so that it cannot take them all. */
const MAX_PER_SITE = 8;
const MAX_HELD = 32; // secrets one page may show

/** Whose address: a site, and the secret that tells its addresses apart. */
export interface Who { readonly origin: string; readonly secret: string }

/**
 * The daemon's label for an address: "web:~", so that no web page can be a label a
 * native program chose, and a hash of the site and the secret. (An origin has no
 * space in it.) A secret is of no use on another site.
 */
export function labelFor(origin: string, secret: string): string {
  return "web:~" + createHash("sha256").update(origin + " " + secret).digest("base64url");
}

const newSecret = () => randomBytes(16).toString("base64url");

/** An error the page sees as a NetworkError with this code. */
export function networkError(code: string, message: string): Error & { code: string } {
  const err = new Error(code + ": " + message) as Error & { code: string };
  err.name = "NetworkError";
  err.code = code;
  return err;
}

/** One spelling per address: `2001:002b::1` and `2001:2b:0::1` are the same. */
const canonical = (a: string) => new URL("http://[" + a + "]").hostname.slice(1, -1);

const overlayAddresses = () => Object.values(networkInterfaces()).flatMap((l) => l ?? []).map((x) => x.address).filter(isOrchidV2);

const OPEN_FOR_MS = 500; // how long the daemon's list of open ports is believed

const isUnspecified = (a: string) => isIPv6(a) && /^[0:]+$/.test(a);

/** The network interface carrying `address` (the tunnel), for multicast. */
export function interfaceOf(address: string): string | undefined {
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (list?.some((x) => x.address === address)) return name;
  }
  return undefined;
}

interface AddressState {
  origin: string;
  address?: Promise<string>;
  users: number;
  over?: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export class Overlay {
  #base: URL;
  #idleMs: number;
  #session?: Promise<string>;
  #sessionReq?: ReturnType<typeof request>;
  #addresses = new Map<string, AddressState>(); // by label
  #lost = new Set<() => void>();
  #closed = false;
  #own: () => string[];
  #sockets = new Set<string>(); // "address port" of pages' own UDP sockets
  #open?: { at: number; ports: Promise<Set<string>> };

  constructor(options: OverlayOptions) {
    this.#base = new URL(options.core);
    this.#idleMs = options.idleMs ?? 60_000;
    this.#own = options.ownAddresses ?? overlayAddresses;
  }

  /** Called when the daemon session is lost: every page connection must go. */
  onLost(fn: () => void): () => void {
    this.#lost.add(fn);
    return () => this.#lost.delete(fn);
  }

  close(): void {
    this.#closed = true;
    for (const a of this.#addresses.values()) clearTimeout(a.timer);
    this.#addresses.clear();
    this.#sessionReq?.destroy();
  }

  #startSession(): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const req = request(new URL("/api/session", this.#base), { method: "POST" });
      this.#sessionReq = req;
      let up = false;
      req.on("error", (e) => { reject(networkError("NO_DAEMON", "the overlay daemon is not running here (" + e.message + ")")); this.#drop(req, up); });
      req.on("response", (res) => {
        if (res.statusCode !== 200) { reject(networkError("NO_DAEMON", "the overlay daemon refused a session (" + res.statusCode + ")")); req.destroy(); return; }
        let text = "";
        let got = false;
        res.on("data", (d) => {
          if (got) return;
          text += d;
          const nl = text.indexOf("\n");
          if (nl < 0) return;
          got = true;
          try { resolve(JSON.parse(text.slice(0, nl)).session); up = true; } catch (e) { reject(e); }
        });
        res.on("close", () => this.#drop(req, up));
      });
      req.end();
    });
  }

  // The session's connection closed: the daemon let go of everything it held.
  #drop(req: ReturnType<typeof request>, up: boolean): void {
    if (this.#sessionReq !== req) return;
    this.#sessionReq = undefined;
    this.#session = undefined;
    if (!up) return;
    this.#session = undefined;
    this.#sessionReq = undefined;
    for (const a of this.#addresses.values()) clearTimeout(a.timer);
    this.#addresses.clear();
    if (!this.#closed) for (const fn of [...this.#lost]) fn();
  }

  async #call(path: string, body: Record<string, unknown>): Promise<any> {
    if (this.#closed) throw networkError("NO_HELPER", "the helper is closing");
    this.#session ??= this.#startSession();
    let session: string;
    try { session = await this.#session; } catch (e) { this.#session = undefined; throw e; }
    return new Promise((resolve, reject) => {
      const req = request(new URL(path, this.#base), { method: "POST", headers: { "Content-Type": "application/json" } }, (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () => {
          let json: any = {};
          try { json = JSON.parse(text); } catch { /* not JSON */ }
          if (res.statusCode === 200) resolve(json);
          else reject(Object.assign(new Error(json.error ?? text), { status: res.statusCode, code: json.code }));
        });
      });
      req.on("error", (e) => reject(networkError("NO_DAEMON", "the overlay daemon is not running here (" + e.message + ")")));
      req.end(JSON.stringify({ ...body, session }));
    });
  }

  // "proto address port" of every port reachable at this machine's addresses: those
  // the daemon opened, and those a program listens on at exactly that address.
  #openPorts(): Promise<Set<string>> {
    if (this.#open && Date.now() - this.#open.at < OPEN_FOR_MS) return this.#open.ports;
    const ports = new Promise<Set<string>>((resolve, reject) => {
      request(new URL("/api/state", this.#base), (res) => {
        let text = "";
        res.on("error", reject);
        res.on("data", (d) => (text += d));
        res.on("end", () => {
          try {
            const s = JSON.parse(text);
            const all = [{ address: s.address, open: s.filter.open, listening: s.filter.listening }, ...s.contexts];
            resolve(new Set(all.flatMap((c: any) => [...c.open, ...(c.listening ?? [])].map((o: any) => [o.proto, canonical(c.address), o.port].join(" ")))));
          } catch (e) { reject(e); }
        });
      }).on("error", reject).end();
    });
    this.#open = { at: Date.now(), ports };
    ports.catch(() => { if (this.#open?.ports === ports) this.#open = undefined; });
    return ports;
  }

  /**
   * May a page send to this port? The daemon's filter decides for other machines,
   * but what goes to one of this machine's own addresses stays in the kernel and
   * never meets a filter: there, only ports the daemon has open or a program listens
   * on at that very address (the daemon says which), or another page's socket. If
   * the daemon cannot say, no.
   */
  async reachable(proto: "tcp" | "udp", host: string, port: number): Promise<boolean> {
    if (!isIPv6(host) || host.includes("%")) return true; // the policy's business
    const address = canonical(host);
    if (!this.#own().some((a) => canonical(a) === address)) return true;
    if (proto === "tcp") this.#open = undefined; // a connection is worth asking for; a datagram is not, each time
    if (proto === "udp" && this.#sockets.has(address + " " + port)) return true;
    return (await this.#openPorts().catch(() => new Set<string>())).has([proto, address, port].join(" "));
  }

  /** Is this UDP port open at any address here? (A group's datagram reaches them all.) */
  async heardHere(port: number): Promise<boolean> {
    for (const s of this.#sockets) if (s.endsWith(" " + port)) return true;
    const open = await this.#openPorts().catch(() => new Set<string>());
    return [...open].some((o) => o.startsWith("udp ") && o.endsWith(" " + port));
  }

  /** A page's UDP socket is at this address and port until the returned call. */
  socketAt(address: string, port: number): () => void {
    const key = canonical(address) + " " + port;
    this.#sockets.add(key);
    return () => { this.#sockets.delete(key); };
  }

  #state(who: Who): AddressState {
    const label = labelFor(who.origin, who.secret);
    let a = this.#addresses.get(label);
    if (!a) this.#addresses.set(label, (a = { origin: who.origin, users: 0 }));
    return a;
  }

  /** The address, asked of the daemon the first time. */
  address(who: Who): Promise<string> {
    const label = labelFor(who.origin, who.secret);
    const a = this.#state(who);
    if (!a.address) {
      a.address = this.#context(label, who.origin);
      a.address.catch(() => { if (this.#addresses.get(label) === a) this.#addresses.delete(label); });
    }
    return a.address;
  }

  async #context(label: string, origin: string): Promise<string> {
    // Those with no sockets are only waiting out their idle time.
    const idle = (site?: string) => [...this.#addresses].filter(([l, a]) => l !== label && a.users === 0 && a.address && (site === undefined || a.origin === site)).map(([l]) => l);
    const of = [...this.#addresses].filter(([l, a]) => l !== label && a.origin === origin && a.address).length;
    if (of >= MAX_PER_SITE) {
      const mine = idle(origin);
      if (mine.length === 0) throw networkError("EBUSY", "this site is using " + of + " addresses already; close another of its pages and try again");
      await this.#release(mine[0]);
    }
    // The label does not say whose it is: the origin goes along, for the status page.
    const ask = () => this.#call("/api/context", { label, origin }).then((r) => r.address as string);
    try {
      return await ask();
    } catch (e: any) {
      if (e?.code !== "FULL") throw e;
      // Full: let go of the idle ones, and try once more.
      const others = idle();
      if (others.length === 0) throw networkError("EBUSY", "too many sites are using the overlay on this machine at once (" + e.message + "); close another site's sockets and try again");
      await Promise.all(others.map((l) => this.#release(l)));
      try { return await ask(); } catch (e2: any) {
        throw networkError("EBUSY", "too many sites are using the overlay on this machine at once (" + e2.message + ")");
      }
    }
  }

  async #release(label: string): Promise<void> {
    const a = this.#addresses.get(label);
    if (!a) return;
    clearTimeout(a.timer);
    this.#addresses.delete(label);
    await this.#call("/api/context/release", { label }).catch(() => {});
  }

  /** Count one socket at the address. The release is idempotent. */
  use(who: Who): () => void {
    const label = labelFor(who.origin, who.secret);
    const a = this.#state(who);
    a.users++;
    clearTimeout(a.timer);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (this.#addresses.get(label) !== a) return;
      if (--a.users > 0) return;
      if (a.over) { void this.#release(label); return; }
      a.timer = setTimeout(() => { if (a.users === 0) void this.#release(label); }, this.#idleMs);
      a.timer.unref?.();
    };
  }

  /** Nobody will ask for this address again: it goes with its last socket. */
  end(who: Who): void {
    const label = labelFor(who.origin, who.secret);
    const a = this.#addresses.get(label);
    if (!a) return;
    a.over = true;
    if (a.users === 0) void this.#release(label);
  }

  /** Join a group as the address. Ask the daemon BEFORE the kernel join. */
  async join(who: Who, group: string): Promise<Release> {
    const address = await this.address(who);
    await this.#call("/api/join", { group, address });
    return once(() => this.#call("/api/leave", { group, address }));
  }
}

function once(fn: () => Promise<unknown>): Release {
  let p: Promise<void> | undefined;
  return () => (p ??= fn().then(() => {}, () => {}));
}

const unavailable = (address: string) => networkError("EADDRNOTAVAIL", address + " is not an address of this page: use ::, or one this site had before");

/**
 * One page connection's view: its site, fixed by the browser's Origin header, and the
 * addresses it may use. It is at one of them at a time: the first made address it
 * binds to, and until then its temporary one. (TCPSocket cannot say where from.)
 */
export class Placement {
  #temporary: Who;
  #temporaryAddress?: string;
  #at?: Promise<Who | undefined>; // settled once it is known to be the page's: undefined if it was not
  #held = new Map<string, Who>(); // address -> what the page showed for it

  constructor(readonly overlay: Overlay, readonly origin: string) {
    this.#temporary = { origin, secret: newSecret() };
  }

  /** The page shows the secret of an address. Whether it is true is seen on use. */
  adopt(address: string, secret: string): void {
    if (!isIPv6(address) || address.includes("%") || typeof secret !== "string" || !/^[\w-]{1,64}$/.test(secret)) return;
    if (this.#held.size >= MAX_HELD) this.#held.delete(this.#held.keys().next().value!);
    this.#held.set(canonical(address), { origin: this.origin, secret });
  }

  /** The secret of the page's own address, the one `::` gave it. */
  secretOf(address: string): string | null {
    return isIPv6(address) && canonical(address) === this.#temporaryAddress ? this.#temporary.secret : null;
  }

  /** A new address for this site, and the secret to have it again. */
  async generate(): Promise<{ address: string; secret: string }> {
    const who = { origin: this.origin, secret: newSecret() };
    const unused = this.overlay.use(who); // kept the idle time, for the page to bind to
    try {
      const address = await this.overlay.address(who);
      this.adopt(address, who.secret);
      return { address, secret: who.secret };
    } finally { unused(); }
  }

  /**
   * Where a socket goes: `::` or nothing is where the page is; else an address it
   * holds. Sockets made one after another agree: a later one waits until an earlier one's
   * address is known to be the page's.
   */
  local(requested?: string): Promise<{ who: Who; address: string }> {
    if (requested === undefined || isUnspecified(requested)) return (this.#at ?? Promise.resolve(undefined)).then((who) => this.#go(who ?? this.#temporary));
    const wanted = isIPv6(requested) && !requested.includes("%") ? canonical(requested) : requested;
    if (wanted === this.#temporaryAddress) return this.#go(this.#temporary);
    const who = this.#held.get(wanted);
    if (!who) return Promise.reject(unavailable(requested));
    const place = this.#go(who).then((found) => {
      if (canonical(found.address) === wanted) return found;
      // Not the secret of that address: forget it, and the address it does make. The
      // page is not told that one, by this socket or another: it could choose a secret
      // and be the same wherever it is embedded, whatever is cleared.
      this.#held.delete(wanted);
      this.overlay.end(who);
      throw unavailable(requested);
    });
    if (!this.#at) {
      const at: Promise<Who | undefined> = place.then(() => who, () => { if (this.#at === at) this.#at = undefined; return undefined; });
      this.#at = at;
    }
    return place;
  }

  async #go(who: Who): Promise<{ who: Who; address: string }> {
    const address = await this.overlay.address(who);
    if (who === this.#temporary) this.#temporaryAddress = canonical(address);
    return { who, address };
  }

  /** The page is gone. */
  end(): void { this.overlay.end(this.#temporary); }
  use(who: Who) { return this.overlay.use(who); }
  join(who: Who, group: string) { return this.overlay.join(who, group); }
  iface(address: string) { return interfaceOf(address); }
}
