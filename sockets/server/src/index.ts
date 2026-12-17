import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { extname, join, sep } from "node:path";
import { WebSocketServer } from "ws";
import { newWebSocketRpcSession } from "capnweb";
import { SocketFactory } from "./factory.js";
import { orchidSocketPolicy, overlaySocketPolicy, type SocketContext, type SocketPolicy } from "./policy.js";
import { Overlay, Placement, type OverlayOptions } from "./overlay.js";

export * from "./policy.js";
export { labelFor, type OverlayOptions } from "./overlay.js";

export interface AuthContext {
  origin?: string;
  remoteAddress?: string;
}

export interface SocketServerOptions {
  port?: number;
  host?: string;
  /** The polyfill as a classic script, a file, given out at /direct-sockets.js. */
  script?: string;
  /** A folder of pages to give out beside it: / is its index.html. What is there at the start, nothing else. */
  pages?: string;
  /** Gate the WebSocket connection (origin / remote address). Default: allow. */
  authorize?: (ctx: AuthContext) => boolean | Promise<boolean>;
  /**
   * Gate each address-bearing socket operation. Default: {@link orchidSocketPolicy}
   * (ORCHIDv2 overlay only). Pass {@link allowAll} for unrestricted dev/test use.
   */
  socketPolicy?: SocketPolicy;
  /**
   * Ping/pong heartbeat interval (ms) used to detect dead connections that never
   * sent a FIN (killed/slept/network-dropped pages). Default: 30000.
   */
  heartbeatIntervalMs?: number;
  /**
   * Overlay mode: each page gets an address of its own from the spoon-core daemon at
   * `overlay.core`, for as long as it is open, and its sockets are bound to it. Its
   * site (the browser's Origin header) may have others made to keep. A connection without an Origin, or with "null",
   * is refused. Default policy then: {@link overlaySocketPolicy}.
   */
  overlay?: OverlayOptions;
}

export interface SocketServer {
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

/** The pages in a folder, by the path each is at: find/index.html is /find/. */
function listPages(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const file = join(e.parentPath, e.name);
    if (!e.isFile() || !TYPES[extname(file)]) continue;
    const at = file.slice(join(dir, sep).length).split(sep).join("/");
    out.set("/" + at.replace(/(^|\/)index\.html$/, "$1"), file);
  }
  return out;
}

export function createSocketServer(options: SocketServerOptions = {}): Promise<SocketServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 7100;
  const authorize = options.authorize ?? (() => true);
  const overlay = options.overlay ? new Overlay(options.overlay) : undefined;
  const socketPolicy = options.socketPolicy ?? (overlay ? overlaySocketPolicy : orchidSocketPolicy);
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30000;

  const pages = options.pages ? listPages(options.pages) : new Map<string, string>();

  // The page's half, from the same build as this half: <script src=".../direct-sockets.js">.
  const http: Server = createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0];
    const reads = req.method === "GET" || req.method === "HEAD";
    const page = reads ? pages.get(url) : undefined;
    if (page) {
      readFile(page).then((body) => {
        res.writeHead(200, { "Content-Type": TYPES[extname(page)], "Content-Length": body.length, "Cache-Control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : body);
      }, () => { res.writeHead(404).end(); });
      return;
    }
    const file = options.script;
    if (!file || url !== "/direct-sockets.js" || !reads) { res.writeHead(404).end(); return; }
    readFile(file).then((js) => {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Content-Length": js.length, "Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" });
      res.end(req.method === "HEAD" ? undefined : js);
    }, () => { res.writeHead(404).end(); });
  });
  const wss = new WebSocketServer({ server: http });

  wss.on("connection", async (ws, req) => {
    // Liveness tracking for the heartbeat below.
    const live = ws as typeof ws & { isAlive?: boolean };
    live.isAlive = true;
    ws.on("pong", () => { live.isAlive = true; });

    const ctx: AuthContext = { origin: req.headers.origin, remoteAddress: req.socket.remoteAddress };
    let allowed: boolean;
    try {
      allowed = await authorize(ctx);
    } catch {
      ws.close(1011, "authorization error");
      return;
    }
    if (!allowed) {
      ws.close(1008, "unauthorized");
      return;
    }
    // Overlay mode: the origin says which site's addresses the page may have. Browsers always send it on a
    // WebSocket; a missing or opaque ("null") one cannot be given an address.
    // (Any local program that is not a browser can send whatever Origin it likes.)
    if (overlay && (!ctx.origin || ctx.origin === "null")) {
      ws.close(1008, "a page with no origin cannot have sockets here");
      return;
    }
    // Each connection owns its own factory (and therefore its own sockets).
    const sockCtx: SocketContext = { origin: ctx.origin, remoteAddress: ctx.remoteAddress };
    const factory = new SocketFactory(socketPolicy, sockCtx, overlay && new Placement(overlay, ctx.origin!));
    if (overlay) {
      // The page is gone (tab closed, connection lost): its sockets close, which
      // closes its ports and leaves its groups.
      ws.on("close", () => factory.dispose());
    }
    newWebSocketRpcSession(ws as unknown as WebSocket, factory);
  });
  // The daemon's session is gone, and with it every address and opening: the
  // pages' sockets are bound to addresses that no longer exist.
  // Closed with 4001, which the polyfill reports as NO_DAEMON.
  overlay?.onLost(() => { for (const client of wss.clients) client.close(4001, "the overlay daemon went away"); });

  // Ping/pong heartbeat: terminate connections that stop responding. A killed,
  // slept, or network-dropped page sends no FIN, so without this the WebSocket —
  // and every socket it owns (e.g. a TCPServerSocket's listening port) — would
  // leak until the OS TCP keepalive eventually times out (hours, or never).
  // terminate() fires 'close', which lets capnweb dispose the connection's
  // SocketFactory and the handles under it, freeing their ports.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const live = ws as typeof ws & { isAlive?: boolean };
      if (live.isAlive === false) {
        ws.terminate();
        continue;
      }
      live.isAlive = false;
      ws.ping();
    }
  }, heartbeatIntervalMs);
  heartbeat.unref(); // don't keep the event loop alive on the heartbeat alone

  return new Promise<SocketServer>((resolve, reject) => {
    // Without this, a listen failure (e.g. EADDRINUSE when the port is already
    // held) is an uncaught 'error' that crashes the process AND leaves this
    // promise pending forever. `ws` forwards the http server's 'error' to the
    // WebSocketServer instance, so the handler must live on `wss`, not `http`.
    // Rejecting after resolve is a harmless no-op.
    wss.on("error", reject);
    http.listen(port, host, () => {
      const addr = http.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      let closing: Promise<void> | undefined;
      resolve({
        port: actualPort,
        url: `ws://${host}:${actualPort}`,
        // Idempotent: repeated close() returns the same in-flight/settled promise.
        close: () =>
          (closing ??= new Promise<void>((res) => {
            clearInterval(heartbeat);
            overlay?.close();
            for (const client of wss.clients) {
              client.terminate();
            }
            wss.close(() => http.close(() => res()));
          })),
      });
    });
  });
}
