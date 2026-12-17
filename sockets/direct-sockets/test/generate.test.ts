// generate(): an address made for this site, which it can bind to again. The helper
// here is a fake: what is tested is what the page's half keeps and says.
import { describe, it, expect, afterEach, vi } from "vitest";
import { WebSocketServer } from "ws";
import { newWebSocketRpcSession, RpcTarget } from "capnweb";
import { createDirectSockets } from "../src/index.js";

const done: (() => unknown)[] = [];
afterEach(async () => { vi.unstubAllGlobals(); for (const f of done.splice(0)) await f(); });

async function helper() {
  const said: unknown[][] = [];
  class Factory extends RpcTarget {
    generate() { said.push(["generate"]); return { address: "2001:2b::" + said.length, secret: "secret" + said.length }; }
    adopt(...a: unknown[]) { said.push(["adopt", ...a]); }
    listenTCP(a: string, o?: { localPort?: number }) { said.push(["listen", a]); if (o?.localPort !== 4000) throw new Error("enough"); return new Server(); }
    secretOf(a: string) { return "of " + a; }
    openUDP(o: { localAddress: string }) { said.push(["udp", o.localAddress]); throw new Error("enough"); }
  }
  class Server extends RpcTarget {
    getOpened() { return { localAddress: "2001:2b::aa", localPort: 4000 }; }
    getClosed() { return new Promise<void>(() => {}); }
    accept() { return new Promise<null>(() => {}); }
  }
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  wss.on("connection", (ws) => { newWebSocketRpcSession(ws as any, new Factory()); });
  await new Promise((r) => wss.on("listening", r));
  done.push(() => { for (const c of wss.clients) c.terminate(); wss.close(); });
  return { said, url: "ws://127.0.0.1:" + (wss.address() as any).port };
}
function storage() {
  const m = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } });
  return m;
}
const tried = (s: { opened: Promise<unknown>; closed: Promise<unknown> }) => { s.closed.catch(() => {}); return s.opened.catch(() => {}); };

describe("generate", () => {
  it("gives an address as text; the next page binds to it, showing the helper the secret first", async () => {
    storage();
    const { said, url } = await helper();
    const one = createDirectSockets({ url }); done.push(one.close);
    const address = await one.TCPServerSocket.generate();
    expect(address).toBe("2001:2b::1");
    const next = createDirectSockets({ url }); done.push(next.close);
    await tried(new next.TCPServerSocket(address, { localPort: 7000 }));
    await tried(new next.UDPSocket({ localAddress: "2001:002b:0::1" }));
    expect(said).toEqual([["generate"], ["adopt", "2001:2b::1", "secret1"], ["listen", "2001:2b::1"], ["adopt", "2001:2b::1", "secret1"], ["udp", "2001:002b:0::1"]]);
  });

  it("UDPSocket makes them too, each a new one; an address not made here is asked for with no secret", async () => {
    storage();
    const { said, url } = await helper();
    const ds = createDirectSockets({ url }); done.push(ds.close);
    expect(await ds.UDPSocket.generate()).not.toBe(await ds.TCPServerSocket.generate());
    await tried(new ds.TCPServerSocket("2001:2b::99"));
    await tried(new ds.TCPServerSocket("::"));
    expect(said.slice(2)).toEqual([["listen", "2001:2b::99"], ["listen", "::"]]);
  });

  it("an address had from :: is one the next page may bind to; :: again is asked for as ever", async () => {
    const kept = storage();
    const { said, url } = await helper();
    const one = createDirectSockets({ url }); done.push(one.close);
    const { localAddress } = await new one.TCPServerSocket("::", { localPort: 4000 }).opened;
    await one.UDPSocket.generate(); // another, which must not displace it
    const next = createDirectSockets({ url }); done.push(next.close);
    said.length = 0;
    await tried(new next.TCPServerSocket(localAddress));
    expect(said).toEqual([["adopt", "2001:2b::aa", "of 2001:2b::aa"], ["listen", "2001:2b::aa"]]);
    expect([...kept.values()].join()).toContain("2001:2b::aa");
  });

  it("the least lately used are forgotten, so that a page opened every day does not fill the site's storage", async () => {
    const kept = storage();
    const old = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ["2001:2b::1:" + (i + 1).toString(16), "s" + i]));
    kept.set("direct-sockets.addresses", JSON.stringify(old));
    const { url } = await helper();
    const ds = createDirectSockets({ url }); done.push(ds.close);
    await tried(new ds.TCPServerSocket("2001:2b::1:1")); // the oldest, used now
    await new ds.TCPServerSocket("::", { localPort: 4000 }).opened;
    const now = Object.keys(JSON.parse(kept.get("direct-sockets.addresses")!));
    expect(now).toHaveLength(1000);
    expect(now).toContain("2001:2b::1:1");
    expect(now).not.toContain("2001:2b::1:2");
    expect(now.at(-1)).toBe("2001:2b::aa");
  });

  it("where the site may store nothing, the address is good while the page is", async () => {
    vi.stubGlobal("localStorage", { getItem() { throw new Error("no"); }, setItem() { throw new Error("no"); } });
    const { said, url } = await helper();
    const ds = createDirectSockets({ url }); done.push(ds.close);
    await tried(new ds.TCPServerSocket(await ds.TCPServerSocket.generate()));
    expect(said.map((x) => x[0])).toEqual(["generate", "adopt", "listen"]);
  });
});
