// Addresses made for this site by generate(). NOT in the Direct Sockets spec: the one
// thing we would add to it. The page gets an address, as text, and may bind to it on
// any later visit. A browser would hold the key with the site's data; here the helper
// makes it again from a secret, which is kept in the site's own storage: so it is
// gone when the site's data is cleared, and kept apart, where the browser keeps
// storage apart, for a page embedded in another site. (The page can read it. It is of
// no use away from this site and this computer.)
import type { Connection } from "./connection.js";
import { fromWire } from "./errors.js";

const KEY = "direct-sockets.addresses";
const canonical = (a: string) => { try { return new URL("http://[" + a + "]").hostname.slice(1, -1); } catch { return a; } };

const unstored: Record<string, string> = {}; // a worker, or a page that may store nothing
function load(): Record<string, string> {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...unstored, ...(typeof kept === "object" ? kept : {}) };
  } catch { return unstored; }
}

export function makeAddresses(connection: () => Connection) {
  return {
    async generate(): Promise<string> {
      const c = connection();
      let made: { address: string; secret: string };
      try { made = await c.factory.generate(); } catch (e) { throw fromWire(c.failure(e)); }
      const address = canonical(made.address);
      try { localStorage.setItem(KEY, JSON.stringify({ ...load(), [address]: made.secret })); } catch { unstored[address] = made.secret; }
      return made.address;
    },
    /** Before binding to `address`: show the helper its secret, if it was made here. */
    show(c: Connection, address: string | undefined): void {
      if (address === undefined) return;
      const known = load();
      const a = canonical(address);
      if (Object.hasOwn(known, a)) Promise.resolve(c.factory.adopt(a, known[a]!)).catch(() => {}); // the bind will say
    },
  };
}
export type Addresses = ReturnType<typeof makeAddresses>;
