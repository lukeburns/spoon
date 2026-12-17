import { describe, it, expect } from "vitest";
import { isOrchidV2, orchidSocketPolicy, allowAll, policyDenied, type SocketPolicy } from "../src/policy.js";

const ctx = {};

describe("isOrchidV2", () => {
  it("accepts literal IPv6 addresses in 2001:20::/28", () => {
    for (const addr of [
      "2001:20::1",
      "2001:20:0:0:0:0:0:1",
      "2001:20::",
      "2001:21::1", // 0x0021 — still within /28 (top 12 bits 0x002)
      "2001:2f:ffff:ffff:ffff:ffff:ffff:ffff", // upper boundary of the /28
      "2001:0020::abcd",
    ]) {
      expect(isOrchidV2(addr), addr).toBe(true);
    }
  });

  it("rejects addresses outside the /28, including ORCHIDv1", () => {
    for (const addr of [
      "2001:10::1", // ORCHIDv1 (RFC 4843) — must be rejected
      "2001:30::1", // 0x0030 — just outside the /28
      "2001:1f::1", // just below
      "2001:db8::1", // documentation
      "::1", // loopback
      "fe80::1", // link-local
      "fc00::1", // unique local
      "ff02::fb", // multicast (mDNS)
      "2002:20::1", // wrong first hextet
    ]) {
      expect(isOrchidV2(addr), addr).toBe(false);
    }
  });

  it("rejects non-IPv6 / non-literal / malformed inputs", () => {
    for (const addr of [
      "192.168.1.1", // IPv4
      "10.0.0.5",
      "::ffff:192.168.1.1", // IPv4-mapped (contains '.')
      "::ffff:2001:20", // not a valid full address
      "2001:20::1%eth0", // zone id
      "example.com", // hostname
      "2001:20.com", // junk
      "2001:20:::1", // malformed
      "12345::", // invalid hextet
      "",
      " 2001:20::1", // leading space
    ]) {
      expect(isOrchidV2(addr), addr).toBe(false);
    }
  });
});

describe("orchidSocketPolicy", () => {
  it("allows ORCHID destinations for every address-bearing op", async () => {
    expect(await orchidSocketPolicy({ type: "connect-tcp", host: "2001:20::1", port: 22 }, ctx)).toBe(true);
    expect(await orchidSocketPolicy({ type: "open-udp", remoteAddress: "2001:20::1", remotePort: 9 }, ctx)).toBe(true);
    expect(await orchidSocketPolicy({ type: "open-udp", localAddress: "2001:20::1" }, ctx)).toBe(true);
    expect(await orchidSocketPolicy({ type: "send-udp", host: "2001:20::2", port: 9 }, ctx)).toBe(true);
    expect(await orchidSocketPolicy({ type: "listen-tcp", localAddress: "2001:20::1" }, ctx)).toBe(true);
  });

  it("denies non-ORCHID destinations for every op", async () => {
    expect(await orchidSocketPolicy({ type: "connect-tcp", host: "127.0.0.1", port: 22 }, ctx)).toBe(false);
    expect(await orchidSocketPolicy({ type: "open-udp", remoteAddress: "8.8.8.8", remotePort: 53 }, ctx)).toBe(false);
    expect(await orchidSocketPolicy({ type: "open-udp", localAddress: "0.0.0.0" }, ctx)).toBe(false);
    expect(await orchidSocketPolicy({ type: "send-udp", host: "192.168.1.1", port: 9 }, ctx)).toBe(false);
    expect(await orchidSocketPolicy({ type: "listen-tcp", localAddress: "0.0.0.0" }, ctx)).toBe(false);
  });

  it("always denies multicast joins (groups are never ORCHID)", async () => {
    expect(await orchidSocketPolicy({ type: "join-group", group: "239.255.13.37" }, ctx)).toBe(false);
    expect(await orchidSocketPolicy({ type: "join-group", group: "ff02::fb" }, ctx)).toBe(false);
    expect(await orchidSocketPolicy({ type: "join-group", group: "2001:20::1" }, ctx)).toBe(false);
  });

  it("denies open-udp with neither remote nor local address", async () => {
    expect(await orchidSocketPolicy({ type: "open-udp" }, ctx)).toBe(false);
  });

  it("validates every address in open-udp (no ORCHID-remote / non-ORCHID-local bind bypass)", async () => {
    // remoteAddress without remotePort is bound mode in the server, so the local
    // bind must ALSO be ORCHID or the open is denied.
    expect(await orchidSocketPolicy({ type: "open-udp", remoteAddress: "2001:20::1", localAddress: "0.0.0.0" }, ctx)).toBe(false);
    // non-ORCHID remote is denied even with an ORCHID local.
    expect(await orchidSocketPolicy({ type: "open-udp", remoteAddress: "8.8.8.8", localAddress: "2001:20::1" }, ctx)).toBe(false);
    // both ORCHID → allowed.
    expect(await orchidSocketPolicy({ type: "open-udp", remoteAddress: "2001:20::1", localAddress: "2001:20::2" }, ctx)).toBe(true);
    // connected mode to ORCHID (remote + port, no local) → allowed.
    expect(await orchidSocketPolicy({ type: "open-udp", remoteAddress: "2001:20::1", remotePort: 9 }, ctx)).toBe(true);
  });
});

describe("allowAll", () => {
  it("permits everything", async () => {
    expect(await allowAll({ type: "connect-tcp", host: "127.0.0.1", port: 1 }, ctx)).toBe(true);
    expect(await allowAll({ type: "join-group", group: "239.0.0.1" }, ctx)).toBe(true);
  });
});

describe("policyDenied", () => {
  it("produces a NotAllowedError carrying code EPERM (survives RPC)", () => {
    const err = policyDenied({ type: "connect-tcp", host: "127.0.0.1", port: 22 });
    expect(err.name).toBe("NotAllowedError");
    expect((err as Error & { code?: string }).code).toBe("EPERM");
    expect(err.message).toMatch(/denied/i);
  });
});

describe("composition", () => {
  it("widens the overlay with a specific allowed host via plain ||", async () => {
    const mine: SocketPolicy = (op, ctx) =>
      orchidSocketPolicy(op, ctx) ||
      (op.type === "connect-tcp" && op.host === "10.0.0.5" && op.port === 8080);

    expect(await mine({ type: "connect-tcp", host: "2001:20::1", port: 1 }, ctx)).toBe(true); // overlay
    expect(await mine({ type: "connect-tcp", host: "10.0.0.5", port: 8080 }, ctx)).toBe(true); // extra
    expect(await mine({ type: "connect-tcp", host: "10.0.0.5", port: 9090 }, ctx)).toBe(false); // wrong port
    expect(await mine({ type: "connect-tcp", host: "127.0.0.1", port: 1 }, ctx)).toBe(false); // neither
  });
});
