// Single-file builds, for places that have no @sockets checkout or node_modules
// (spoon's Linux containers, a plain static page):
//
//   node scripts/bundle.mjs <outdir>
//
//   <outdir>/helper.mjs                 the helper's CLI (sockets-server), for Node
//   <outdir>/polyfill.mjs               createDirectSockets, for Node
//   <outdir>/direct-sockets.browser.js  a classic script that installs the polyfill in a page
import * as esbuild from "esbuild";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const out = process.argv[2];
if (!out) { console.error("usage: node scripts/bundle.mjs <outdir>"); process.exit(2); }
const common = { bundle: true, conditions: ["source"], logLevel: "warning", legalComments: "none" };
// ws is CommonJS and requires Node's built-ins; an ESM bundle needs a real require.
const requireShim = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);";

await esbuild.build({ ...common, entryPoints: [join(root, "server/src/cli.ts")], outfile: join(out, "helper.mjs"), platform: "node", format: "esm", target: "node22", external: ["bufferutil", "utf-8-validate"], banner: { js: requireShim } });
await esbuild.build({ ...common, entryPoints: [join(root, "direct-sockets/src/index.ts")], outfile: join(out, "polyfill.mjs"), platform: "node", format: "esm", target: "node22" });
await esbuild.build({ ...common, entryPoints: [join(root, "direct-sockets/src/browser.ts")], outfile: join(out, "direct-sockets.browser.js"), platform: "browser", format: "iife", target: "es2022", minify: true });
