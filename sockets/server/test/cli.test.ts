import { describe, it, expect } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { newWebSocketRpcSession } from "capnweb";
import { track } from "./helpers.js";

// vite-node handles the .js→.ts import remapping that the whole module graph relies on
const VITE_NODE = resolve(import.meta.dirname, "../../../node_modules/.bin/vite-node");

describe("CLI", () => {
  it("starts a server that answers ping", async () => {
    const child: ChildProcess = track(
      spawn(VITE_NODE, ["server/src/cli.ts", "--port", "0"], {
        stdio: ["ignore", "pipe", "inherit"],
        env: { ...process.env },
      }),
      (c) => c.kill("SIGINT"),
    );
    // Fix 1: guarantee child is killed on both success and failure paths
    try {
      const url: string = await new Promise((res, rej) => {
        // Fix 3: accumulate stdout chunks before matching
        let buf = "";
        child.stdout!.on("data", (b: Buffer) => {
          buf += b.toString();
          // Fix 2: store timeout handle so we can clear it on success
          const m = buf.match(/listening on (ws:\/\/\S+)/);
          if (m) {
            clearTimeout(t);
            res(m[1]);
          }
        });
        child.once("error", rej);
        // Fix 2: store the timeout handle
        const t = setTimeout(() => rej(new Error("CLI did not start")), 10000);
      });
      const factory = newWebSocketRpcSession<{ ping(): string }>(url);
      expect(await factory.ping()).toBe("pong");
    } finally {
      // Fix 1: always kill the child process
      child.kill("SIGINT");
    }
  });
});
