import { describe, it, expect } from "vitest";
import { normalizeTcpOptions, normalizeUdpOptions } from "../src/options.js";

describe("normalizeTcpOptions", () => {
  it("returns an empty object for undefined input", () => {
    expect(normalizeTcpOptions()).toEqual({});
  });

  it("throws when keepAliveDelay is below the 1000ms minimum", () => {
    expect(() => normalizeTcpOptions({ keepAliveDelay: 500 })).toThrow(/keepAliveDelay/);
  });

  it("keeps a valid keepAliveDelay", () => {
    expect(normalizeTcpOptions({ keepAliveDelay: 1000 })).toEqual({ keepAliveDelay: 1000 });
  });
});

describe("normalizeUdpOptions", () => {
  it("accepts connected mode (remoteAddress + remotePort)", () => {
    expect(normalizeUdpOptions({ remoteAddress: "1.2.3.4", remotePort: 5000 })).toEqual({
      remoteAddress: "1.2.3.4",
      remotePort: 5000,
    });
  });

  it("accepts bound mode (localAddress)", () => {
    expect(normalizeUdpOptions({ localAddress: "0.0.0.0" })).toEqual({ localAddress: "0.0.0.0" });
  });

  it("throws when neither remote nor local address is given", () => {
    expect(() => normalizeUdpOptions({})).toThrow(/UDPSocket/);
  });
});
