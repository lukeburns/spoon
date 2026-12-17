import { makeAddresses } from "./addresses.js";
import { openConnection, type Connection } from "./connection.js";
import { makeTcpSocket } from "./tcp-socket.js";
import { makeUdpSocket, MulticastController } from "./udp-socket.js";
import { makeTcpServerSocket } from "./tcp-server-socket.js";

export { toUint8Array } from "./coerce.js";
export type * from "./types.js";

export interface DirectSocketsOptions { url?: string }

export function createDirectSockets(options: DirectSocketsOptions = {}) {
  const url = options.url ?? "ws://localhost:7100";
  // One connection while it lasts; a socket made after it failed makes a new one.
  let conn: Connection | undefined;
  const connection = () => (conn && !conn.dead ? conn : (conn = openConnection(url)));

  const { TCPSocket, adopt } = makeTcpSocket(connection);
  const addresses = makeAddresses(connection);
  const UDPSocket = makeUdpSocket(connection, addresses);
  const TCPServerSocket = makeTcpServerSocket(connection, adopt, addresses);
  const globals = { TCPSocket, UDPSocket, TCPServerSocket, MulticastController } as const;

  return {
    TCPSocket,
    UDPSocket,
    TCPServerSocket,
    MulticastController,
    /**
     * Define the interfaces on `target` (globalThis), as a browser does: not
     * enumerable, writable, configurable. A name already there (a browser's own
     * implementation) is left alone. Returns a function that takes them away again.
     */
    install(target: object = globalThis): () => void {
      const t = target as Record<string, unknown>;
      const added: string[] = [];
      for (const [name, value] of Object.entries(globals)) {
        if (t[name] !== undefined) continue;
        Object.defineProperty(t, name, { value, writable: true, configurable: true, enumerable: false });
        added.push(name);
      }
      return () => {
        for (const name of added) if (t[name] === globals[name as keyof typeof globals]) delete t[name];
      };
    },
    close: async () => { conn?.close(); },
  };
}

export type DirectSockets = ReturnType<typeof createDirectSockets>;
