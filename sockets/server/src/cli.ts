#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { createSocketServer, allowAll } from "./index.js";

function parseArg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const port = Number(parseArg("port", "7100"));
const host = parseArg("host", "127.0.0.1");
// Default policy is orchidSocketPolicy (overlay-only). --allow-all opts into
// unrestricted dev-mode behavior.
const unrestricted = process.argv.includes("--allow-all");
// --core http://127.0.0.1:7300: overlay mode, one address per web origin from that
// spoon-core daemon (see README).
const core = process.argv.includes("--core") ? parseArg("core", "http://127.0.0.1:7300") : undefined;

// Fix 4: guard against non-numeric --port values
if (Number.isNaN(port)) {
  process.stderr.write("error: --port must be a number\n");
  process.exit(1);
}

// Beside this file in the bundle (scripts/bundle.mjs); run from source there is none.
const script = fileURLToPath(new URL("./direct-sockets.browser.js", import.meta.url));

const pages = parseArg("pages", "") || undefined;
const server = await createSocketServer({ port, script, pages, host, socketPolicy: unrestricted ? allowAll : undefined, overlay: core ? { core } : undefined });
process.stdout.write(`listening on ${server.url}\n`);

process.once("SIGTERM", async () => {
  await server.close();
  process.exit(0);
});
process.once("SIGINT", async () => {
  await server.close();
  process.exit(0);
});
// --with-stdin: end when standard input does, so with whoever started this, however they end.
if (process.argv.includes("--with-stdin")) {
  process.stdin.on("end", async () => { await server.close(); process.exit(0); }).on("error", () => process.exit(0)).resume();
}
