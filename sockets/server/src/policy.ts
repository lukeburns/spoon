import { isIPv6 } from "node:net";

/**
 * Connection context captured at WebSocket connect — the same data as
 * {@link AuthContext}, made available to per-operation policy decisions.
 */
export interface SocketContext {
  origin?: string;
  remoteAddress?: string;
}

/** An address-bearing socket operation a policy authorizes. */
export type SocketOperation =
  | { type: "connect-tcp"; host: string; port: number }
  | { type: "open-udp"; remoteAddress?: string; remotePort?: number; localAddress?: string; localPort?: number }
  | { type: "send-udp"; host: string; port: number } // bound-mode UDP, per datagram
  | { type: "listen-tcp"; localAddress: string; localPort?: number }
  | { type: "join-group"; group: string; sourceAddress?: string };

/**
 * Per-operation authorization hook. Returns true to allow the operation.
 * Compose with plain `||`/`&&`; see {@link orchidSocketPolicy} and {@link allowAll}.
 */
export type SocketPolicy = (op: SocketOperation, ctx: SocketContext) => boolean | Promise<boolean>;

// ORCHIDv2 prefix is 2001:20::/28 (RFC 7343). The first 28 bits are fixed:
// bytes 0x20 0x01 0x00, then the top nibble of byte 3 is 0x2.
const ORCHID_B0 = 0x20;
const ORCHID_B1 = 0x01;
const ORCHID_B2 = 0x00;
const ORCHID_B3_TOP_NIBBLE = 0x20;

/**
 * True iff `address` is a literal IPv6 address inside the ORCHIDv2 overlay
 * prefix 2001:20::/28 (RFC 7343). Hostnames, IPv4, IPv4-mapped IPv6, zone-id
 * forms, the deprecated ORCHIDv1 prefix (2001:10::/28), and malformed input all
 * return false. No DNS resolution is performed — there is no rebinding surface.
 */
export function isOrchidV2(address: string): boolean {
  if (typeof address !== "string") return false;
  // Pure IPv6 hextet form only: reject IPv4/IPv4-mapped ('.') and zone ids ('%').
  if (address.includes(".") || address.includes("%")) return false;
  if (!isIPv6(address)) return false;
  const head = ipv6FirstFourBytes(address);
  if (!head) return false;
  return (
    head[0] === ORCHID_B0 &&
    head[1] === ORCHID_B1 &&
    head[2] === ORCHID_B2 &&
    (head[3] & 0xf0) === ORCHID_B3_TOP_NIBBLE
  );
}

// Expand a node-validated, '.'/'%'-free IPv6 literal to its first four bytes
// (enough for the /28 prefix check). Returns null on any structural surprise.
function ipv6FirstFourBytes(address: string): Uint8Array | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;

  const head = halves[0] ? halves[0].split(":") : [];
  let groups: string[];
  if (halves.length === 1) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    const tail = halves[1] ? halves[1].split(":") : [];
    const missing = 8 - (head.length + tail.length);
    if (missing < 1) return null; // "::" must compress at least one zero group
    groups = [...head, ...Array(missing).fill("0"), ...tail];
  }
  if (groups.length !== 8) return null;

  const bytes = new Uint8Array(4);
  for (let i = 0; i < 2; i++) {
    const hextet = groups[i];
    if (!/^[0-9a-fA-F]{1,4}$/.test(hextet)) return null;
    const v = parseInt(hextet, 16);
    bytes[i * 2] = (v >> 8) & 0xff;
    bytes[i * 2 + 1] = v & 0xff;
  }
  return bytes;
}

function orchidAddress(op: SocketOperation): boolean {
  switch (op.type) {
    case "connect-tcp":
      return isOrchidV2(op.host);
    case "open-udp":
      // Validate EVERY address the socket will actually use. The server treats
      // a remoteAddress without a remotePort as bound mode, so checking only the
      // remote would let a non-ORCHID localAddress bind through (listener bypass).
      if (op.remoteAddress === undefined && op.localAddress === undefined) return false;
      if (op.remoteAddress !== undefined && !isOrchidV2(op.remoteAddress)) return false;
      if (op.localAddress !== undefined && !isOrchidV2(op.localAddress)) return false;
      return true;
    case "send-udp":
      return isOrchidV2(op.host);
    case "listen-tcp":
      return isOrchidV2(op.localAddress);
    case "join-group":
      return false; // multicast groups are never ORCHID
  }
}

/**
 * The secure default: confines every address-bearing operation to the ORCHIDv2
 * overlay (2001:20::/28) and denies multicast. A plain {@link SocketPolicy} —
 * plug it in directly, or compose it inside a custom policy with `||`/`&&`.
 */
export const orchidSocketPolicy: SocketPolicy = (op) => orchidAddress(op);

/**
 * True iff `address` is a literal IPv6 group address in ff15::/16: the overlay's
 * groups (transient, site-local scope), as spoon-core makes them from a word.
 */
export function isOverlayGroup(address: string): boolean {
  if (typeof address !== "string" || address.includes(".") || address.includes("%")) return false;
  return isIPv6(address) && /^ff15:/i.test(address);
}

/**
 * Overlay mode: destinations in the ORCHIDv2 prefix, and the overlay's groups for
 * UDP (send, connect, join). The local address is the origin's own, already put
 * in place by the helper, so it is checked like any other.
 */
export const overlaySocketPolicy: SocketPolicy = (op) => {
  switch (op.type) {
    case "connect-tcp":
    case "listen-tcp":
      return orchidAddress(op);
    case "open-udp":
      if (op.localAddress !== undefined && !isOrchidV2(op.localAddress)) return false;
      if (op.remoteAddress !== undefined && !isOrchidV2(op.remoteAddress) && !isOverlayGroup(op.remoteAddress)) return false;
      return op.localAddress !== undefined || op.remoteAddress !== undefined;
    case "send-udp":
      return isOrchidV2(op.host) || isOverlayGroup(op.host);
    case "join-group":
      return isOverlayGroup(op.group) && op.sourceAddress === undefined;
  }
};

/** Permits every operation. For dev/test or explicit unrestricted use. */
export const allowAll: SocketPolicy = () => true;

function describeOp(op: SocketOperation): string {
  switch (op.type) {
    case "connect-tcp":
      return `connect-tcp ${op.host}:${op.port}`;
    case "open-udp":
      return `open-udp ${op.remoteAddress ?? op.localAddress ?? "(unspecified)"}`;
    case "send-udp":
      return `send-udp ${op.host}:${op.port}`;
    case "listen-tcp":
      return `listen-tcp ${op.localAddress}`;
    case "join-group":
      return `join-group ${op.group}`;
  }
}

/**
 * The error a denied operation rejects with: a `NotAllowedError` carrying an
 * own-enumerable `code: "EPERM"` so it survives capnweb RPC (like mapNodeError).
 */
export function policyDenied(op: SocketOperation): Error & { code?: string } {
  const err: Error & { code?: string } = new Error(`socket operation denied by policy: ${describeOp(op)}`);
  err.name = "NotAllowedError";
  err.code = "EPERM";
  return err;
}
