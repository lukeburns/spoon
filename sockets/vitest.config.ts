import { defineConfig } from "vitest/config";

export default defineConfig({
  // Resolve workspace @sockets/* packages to their TS source in dev/test.
  // Published package.json `exports` point at dist; the "source" condition
  // (matched here, by tsc's customConditions, and by the e2e esbuild) keeps
  // the in-repo loop on src with no build step. Bare Node has no "source"
  // condition, so it resolves to the built dist.
  resolve: {
    conditions: ["source"],
  },
  test: {
    environment: "node",
    include: ["**/test/**/*.test.ts"],
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});
