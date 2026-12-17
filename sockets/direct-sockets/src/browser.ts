// The polyfill as one classic script for a page: on load it defines the global
// TCPSocket / UDPSocket / TCPServerSocket (unless the browser has its own), talking
// to the helper at globalThis.DIRECT_SOCKETS_URL, else ws://localhost:7100. The
// helper is reached on the page's first socket operation, not before.
import { createDirectSockets } from "./index.js";

// Loaded over https, the connection is by wss to where the script came from: a browser
// may refuse a page of that kind a plain ws one.
const from = typeof document === "undefined" ? null : (document.currentScript as HTMLScriptElement | null)?.src;
// Loaded from the address that is "the spoon here" on every machine, it is by that too:
// to a browser both are the same public address, where localhost is another, which it
// refuses a plain http page.
const HERE = "http://[2001:20::1]/direct-sockets.js";
const beside = from === HERE ? "ws://[2001:20::1]/" : from?.startsWith("https://") && new URL(from).pathname === "/direct-sockets.js" ? "wss://" + new URL(from).host + "/sockets" : undefined;
const url = (globalThis as { DIRECT_SOCKETS_URL?: string }).DIRECT_SOCKETS_URL ?? beside ?? "ws://localhost:7100";
createDirectSockets({ url }).install();
