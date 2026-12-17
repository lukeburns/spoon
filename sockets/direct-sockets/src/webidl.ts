// The WebIDL conversions the Direct Sockets IDL asks for, done by hand: a native
// implementation gets these from its bindings. https://webidl.spec.whatwg.org/#es-type-mapping

export function toDOMString(v: unknown): string {
  if (typeof v === "symbol") throw new TypeError("a Symbol cannot be converted to a string");
  return String(v);
}

export const toBoolean = (v: unknown): boolean => Boolean(v);

function toNumber(v: unknown): number {
  if (typeof v === "bigint" || typeof v === "symbol") throw new TypeError("cannot convert " + typeof v + " to a number");
  return Number(v);
}

/** An integer type with [EnforceRange]: NaN, infinities and out-of-range values are TypeErrors. */
function enforceRange(v: unknown, max: number, what: string): number {
  const x = toNumber(v);
  if (!Number.isFinite(x)) throw new TypeError(what + " is not a finite number");
  const t = Math.trunc(x);
  if (t < 0 || t > max) throw new TypeError(what + " is outside the range 0 to " + max);
  return t;
}

export const enforceOctet = (v: unknown, what: string) => enforceRange(v, 0xff, what);
export const enforceUnsignedShort = (v: unknown, what: string) => enforceRange(v, 0xffff, what);
export const enforceUnsignedLong = (v: unknown, what: string) => enforceRange(v, 0xffffffff, what);

/** `unsigned short` without [EnforceRange]: modulo 2^16, NaN and infinities to 0. */
export function toUnsignedShort(v: unknown): number {
  const x = toNumber(v);
  if (!Number.isFinite(x)) return 0;
  const t = Math.trunc(x);
  return ((t % 65536) + 65536) % 65536;
}

export function toEnum<T extends string>(v: unknown, values: readonly T[], what: string): T {
  const s = toDOMString(v);
  if (!(values as readonly string[]).includes(s)) throw new TypeError(`'${s}' is not a valid value for ${what}`);
  return s as T;
}

/** A dictionary argument: undefined and null are an empty one; anything else must be an object. */
export function toDictionary(v: unknown, what: string): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" && typeof v !== "function") throw new TypeError(what + " is not an object");
  return v as Record<string, unknown>;
}

/**
 * Read a dictionary's members in WebIDL's order (lexicographic), converting each
 * that is present (not undefined). Getters on the caller's object run once, in that order.
 */
export function readDictionary<T>(dict: Record<string, unknown>, members: { [K in keyof T]-?: (v: unknown) => T[K] }): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(members).sort() as (keyof T & string)[]) {
    const v = dict[key];
    if (v !== undefined) out[key] = members[key](v);
  }
  return out;
}

/** A BufferSource as the IDL has it: no [AllowShared], so nothing over a SharedArrayBuffer. */
export function isBufferSource(v: unknown): v is ArrayBuffer | ArrayBufferView {
  const shared = (b: unknown) => typeof SharedArrayBuffer !== "undefined" && b instanceof SharedArrayBuffer;
  if (v instanceof ArrayBuffer) return true;
  return ArrayBuffer.isView(v) && !shared(v.buffer);
}

/** "Get a copy of the buffer source": a fresh Uint8Array the caller cannot change afterwards. */
export function copyBufferSource(v: unknown, what: string): Uint8Array {
  if (!isBufferSource(v)) throw new TypeError(what + " is not a BufferSource");
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
  return new Uint8Array(v as ArrayBuffer).slice();
}

// Addresses. "A valid IP address" in the spec is an IPv4 dotted quad or an IPv6
// literal, with no zone (Chromium parses with net::IPAddress::AssignFromIPLiteral).

const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function isIPv4(s: string): boolean { return V4.test(s); }

/** The 16 bytes of an IPv6 literal, or null if it is not one (no zone ids). */
export function ipv6Bytes(s: string): Uint8Array | null {
  if (!/^[0-9a-fA-F:.]+$/.test(s) || s.length > 45) return null;
  let head = s;
  let tail4: number[] = [];
  const lastColon = s.lastIndexOf(":");
  if (s.includes(".")) {
    const v4 = s.slice(lastColon + 1);
    if (!isIPv4(v4)) return null;
    tail4 = v4.split(".").map(Number);
    head = s.slice(0, lastColon + 1) + (s[lastColon - 1] === ":" ? "" : "0");
    // Re-express the dotted tail as two hextets.
    head = s.slice(0, lastColon + 1) + ((tail4[0] << 8) | tail4[1]).toString(16) + ":" + ((tail4[2] << 8) | tail4[3]).toString(16);
  }
  const halves = head.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const a = parse(halves[0]);
  const b = halves.length === 2 ? parse(halves[1]) : [];
  if ([...a, ...b].some((h) => !/^[0-9a-fA-F]{1,4}$/.test(h))) return null;
  const missing = 8 - a.length - b.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...a, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...b].map((h) => parseInt(h, 16));
  const bytes = new Uint8Array(16);
  groups.forEach((g, i) => { bytes[2 * i] = g >> 8; bytes[2 * i + 1] = g & 0xff; });
  return bytes;
}

export const isIPv6 = (s: string) => ipv6Bytes(s) !== null;
export const isIP = (s: string) => isIPv4(s) || isIPv6(s);

export function isMulticast(s: string): boolean {
  if (isIPv4(s)) { const first = Number(s.split(".")[0]); return first >= 224 && first <= 239; }
  const b = ipv6Bytes(s);
  return b !== null && b[0] === 0xff;
}

export function isLoopback(s: string): boolean {
  if (isIPv4(s)) return s.startsWith("127.");
  const b = ipv6Bytes(s);
  return b !== null && b.slice(0, 15).every((x) => x === 0) && b[15] === 1;
}

export function isUnspecified(s: string): boolean {
  if (isIPv4(s)) return s === "0.0.0.0";
  const b = ipv6Bytes(s);
  return b !== null && b.every((x) => x === 0);
}

/** One spelling per address, for comparing two: IPv4 as is, IPv6 as its bytes in hex. */
export function addressKey(s: string): string {
  const b = ipv6Bytes(s);
  return b ? [...b].map((x) => x.toString(16).padStart(2, "0")).join("") : s;
}

/** Give a class the shape of a WebIDL interface: its name, length, toStringTag, and enumerable members. */
export function asInterface(cls: Function, name: string, length: number): void {
  Object.defineProperty(cls, "name", { value: name, configurable: true });
  Object.defineProperty(cls, "length", { value: length, configurable: true });
  const proto = cls.prototype;
  for (const key of Object.getOwnPropertyNames(proto)) {
    if (key === "constructor") continue;
    const d = Object.getOwnPropertyDescriptor(proto, key)!;
    Object.defineProperty(proto, key, { ...d, enumerable: true });
    if (typeof d.value === "function") Object.defineProperty(d.value, "name", { value: key, configurable: true });
    if (d.get) Object.defineProperty(d.get, "name", { value: "get " + key, configurable: true });
  }
  Object.defineProperty(proto, Symbol.toStringTag, { value: name, configurable: true });
}
