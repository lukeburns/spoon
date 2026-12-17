import { describe, it, expect } from "vitest";
import { mapNodeError } from "../src/errors.js";

describe("mapNodeError", () => {
  it("maps ECONNREFUSED to a NetworkError-shaped error", () => {
    const err = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const mapped = mapNodeError(err);
    expect(mapped.name).toBe("NetworkError");
    expect(mapped.message).toContain("ECONNREFUSED");
  });

  it("passes through an unknown error as a generic NetworkError", () => {
    const mapped = mapNodeError(new Error("boom"));
    expect(mapped.name).toBe("NetworkError");
  });

  it("attaches errno as own-enumerable .code so it survives capnweb RPC serialization", () => {
    const err = Object.assign(new Error("x"), { code: "ECONNREFUSED" });
    const mapped = mapNodeError(err);
    expect(mapped.code).toBe("ECONNREFUSED");
    expect(Object.prototype.hasOwnProperty.call(mapped, "code")).toBe(true);
    expect(Object.keys(mapped)).toContain("code");
  });
});
