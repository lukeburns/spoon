import { describe, it, expect, afterEach } from "vitest";
import { createDirectSockets } from "../src/index.js";

afterEach(() => { delete (globalThis as Record<string, unknown>).TCPSocket; });

describe("install()", () => {
  it("defines globalThis.TCPSocket and restores on uninstall", () => {
    expect((globalThis as Record<string, unknown>).TCPSocket).toBeUndefined();
    const ds = createDirectSockets({ url: "ws://localhost:7100" });
    const uninstall = ds.install();
    expect((globalThis as Record<string, unknown>).TCPSocket).toBe(ds.TCPSocket);
    uninstall();
    expect((globalThis as Record<string, unknown>).TCPSocket).toBeUndefined();
  });

  it("does not overwrite an existing (native) TCPSocket", () => {
    const native = class {};
    (globalThis as Record<string, unknown>).TCPSocket = native;
    const ds = createDirectSockets({ url: "ws://localhost:7100" });
    ds.install();
    expect((globalThis as Record<string, unknown>).TCPSocket).toBe(native);
  });
});
