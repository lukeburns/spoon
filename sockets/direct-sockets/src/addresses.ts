// The addresses this site has had, from `::` or generate(). The page gets an address,
// as text, and may bind to it on any later visit. (generate() is NOT in the Direct
// Sockets spec. `::` does as well, but that it opens a socket.) A browser would hold the key with the site's data; here the helper
// makes it again from a secret, which is kept in the site's own storage: so it is
// gone when the site's data is cleared, and kept apart, where the browser keeps
// storage apart, for a page embedded in another site. (The page can read it. It is of
// no use away from this site and this computer.)
import type { Connection } from "./connection.js";
import { fromWire } from "./errors.js";

const KEY = "direct-sockets.addresses";
const canonical = (a: string) => { try { return new URL("http://[" + a + "]").hostname.slice(1, -1); } catch { return a; } };

const MOST = 1000; // the least lately used are forgotten past this many

const unstored: Record<string, string> = {}; // a worker, or a page that may store nothing
function load(): Record<string, string> {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...unstored, ...(typeof kept === "object" ? kept : {}) };
  } catch { return unstored; }
}

/** Remember an address, as the one used last. */
function save(address: string, secret: string): void {
  try {
    const { [address]: _, ...others } = load();
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...Object.entries(others), [address, secret]].slice(-MOST))));
  } catch { unstored[address] = secret; }
}

export function makeAddresses(connection: () => Connection) {
  return {
    async generate(): Promise<string> {
      const c = connection();
      let made: { address: string; secret: string };
      try { made = await c.factory.generate(); } catch (e) { throw fromWire(c.failure(e)); }
      save(canonical(made.address), made.secret);
      return made.address;
    },
    /** Bound to `::`, the page is at `address`: keep its secret, to bind to it again. */
    async keep(c: Connection, address: string): Promise<void> {
      const a = canonical(address);
      if (Object.hasOwn(load(), a)) return;
      const secret = await Promise.resolve(c.factory.secretOf(a)).catch(() => null);
      if (secret) save(a, secret);
    },
    /** Before binding to `address`: show the helper its secret, if this site has had it. */
    show(c: Connection, address: string | undefined): void {
      if (address === undefined) return;
      const known = load();
      const a = canonical(address);
      if (!Object.hasOwn(known, a)) return;
      save(a, known[a]!);
      Promise.resolve(c.factory.adopt(a, known[a]!)).catch(() => {}); // the bind will say
    },
  };
}
export type Addresses = ReturnType<typeof makeAddresses>;
