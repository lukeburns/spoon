// Static dev server for the Playwright e2e: esbuild bundles e2e/fixtures/entry.ts
// (pulling in the polyfill + capnweb) into a browser ESM module and serves it,
// alongside the static page.html, over plain http. Started by playwright.config.ts's
// `webServer`. Outputs are served from memory, so nothing is written to the repo.
import * as esbuild from "esbuild";
import { join } from "node:path";

const here = import.meta.dirname;
const fixtures = join(here, "fixtures");
const host = process.env.E2E_HOST ?? "127.0.0.1";
const port = Number(process.env.E2E_PORT ?? "5599");

const ctx = await esbuild.context({
  entryPoints: [join(fixtures, "entry.ts")],
  outfile: join(fixtures, "entry.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  // Resolve @sockets/* to TS source (their published exports point at dist).
  conditions: ["source"],
  // Serve the bundle from memory only — don't write entry.js into the repo.
  write: false,
  logLevel: "warning",
});

const server = await ctx.serve({ servedir: fixtures, host, port });
console.log(`e2e static server listening on http://${host}:${server.port}`);

const shutdown = async () => {
  await ctx.dispose();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
