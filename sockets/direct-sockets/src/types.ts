// Page-facing (consumer-visible) types for the Direct Sockets polyfill.
// These differ from the wire-level @sockets/protocol RPC interfaces:
//   - writables accept BufferSource (ArrayBufferView | ArrayBuffer), not just Uint8Array
//   - PageMulticastController exposes the synchronous joinedGroups attribute

// Re-export the shared read-side message type (readable chunks are already Uint8Array-framed).
import type { UDPMessage } from "@sockets/protocol";
export type { UDPMessage };

/** TCP socket open info as seen by page consumers. */
export interface TCPSocketPageOpenInfo {
  readable: ReadableStream<Uint8Array>;
  /** coerced from Uint8Array wire type — consumers may write any BufferSource */
  writable: WritableStream<BufferSource>;
  remoteAddress: string;
  remotePort: number;
  localAddress: string;
  localPort: number;
}

/** Outgoing UDP datagram shape expected by the coerced UDP writable. */
export interface UDPOutgoingMessage {
  /** coerced from Uint8Array wire type — consumers may provide any BufferSource */
  data: BufferSource;
  remoteAddress?: string;
  remotePort?: number;
}

/** A source-specific membership, as joinedGroups lists it (any-source ones are plain strings). */
export interface MulticastMembership {
  groupAddress: string;
  sourceAddress?: string;
}

/** Multicast controller as seen by page consumers (superset of wire MulticastControllerHandle). */
export interface PageMulticastController {
  /** Synchronous snapshot of currently joined multicast groups (a FrozenArray). */
  readonly joinedGroups: readonly (string | MulticastMembership)[];
  joinGroup(groupAddress: string, options?: { sourceAddress?: string }): Promise<void>;
  leaveGroup(groupAddress: string, options?: { sourceAddress?: string }): Promise<void>;
}

/** UDP socket open info as seen by page consumers. */
export interface UDPSocketPageOpenInfo {
  readable: ReadableStream<UDPMessage>;
  writable: WritableStream<UDPOutgoingMessage>;
  remoteAddress?: string;
  remotePort?: number;
  localAddress: string;
  localPort: number;
  multicastController?: PageMulticastController;
}

