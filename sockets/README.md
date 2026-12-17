# direct-sockets

A drop-in polyfill of the W3C/WICG [Direct Sockets API](https://wicg.github.io/direct-sockets/)
(`TCPSocket`, `UDPSocket`, `TCPServerSocket`) for **ordinary web pages**, backed by a
local Node.js helper that owns the real OS sockets and bridged over
[Cap'n Web](https://github.com/cloudflare/capnweb) RPC.

The Direct Sockets API is normally restricted to Isolated Web Apps (IWAs). This
project lets code written against that API run unchanged in a normal page —
**safely** — by confining, *by default*, every socket operation to
[ORCHIDv2](https://www.rfc-editor.org/rfc/rfc7343.html) overlay addresses
(`2001:20::/28`). See [Security model](#security-model); it's the whole point.

```
┌────────────────────────┐      ws://localhost:7100       ┌──────────────────────────┐
│  Normal web page        │  ◀── Cap'n Web RPC (bidi) ──▶  │  @sockets/server (Node)   │
│  @sockets/polyfill      │     streams pumped by capnweb  │  net / dgram (real OS     │
│  global TCPSocket /     │                                │  sockets) + SocketPolicy  │
│  UDPSocket /            │                                │  (ORCHID-only default)    │
│  TCPServerSocket        │                                │                           │
└────────────────────────┘                                └──────────────────────────┘
```

## Packages

| Package | Location | Role |
|---|---|---|
| `@sockets/server` | `server/` | Node helper that owns real `net`/`dgram` sockets, exposes a Cap'n Web `SocketFactory` over a localhost WebSocket, and enforces the socket policy. Ships a CLI. |
| `@sockets/polyfill` | `direct-sockets/` | Browser side. `createDirectSockets().install()` defines the global `TCPSocket`/`UDPSocket`/`TCPServerSocket`, talking to the server over Cap'n Web. |
| `@sockets/protocol` | `protocol/` | Shared types, option normalization, and error mapping. |

> **Status:** the packages are not yet published to npm. Build from source (see
> [Development](#development)); the `npx`/`import` snippets below show the intended
> published usage.

## Quick start

**1. Run the local helper** (ORCHID-only by default):

```sh
npx @sockets/server --port 7100
# unrestricted dev mode (allows loopback/LAN/public — see Security model):
npx @sockets/server --port 7100 --allow-all
```

**2. Use the polyfill in a page** served over `http://localhost`:

```js
import { createDirectSockets } from "@sockets/polyfill";

createDirectSockets({ url: "ws://localhost:7100" }).install();

// The W3C Direct Sockets globals now exist:
const socket = new TCPSocket("2001:20::abcd", 22);
const { readable, writable, remoteAddress, remotePort } = await socket.opened;
const writer = writable.getWriter();
await writer.write(new TextEncoder().encode("hello"));
```

`install()` only defines a global if it isn't already present (a real IWA keeps its
native implementation) and returns an `uninstall` function. You can also use the
non-global classes returned by `createDirectSockets()` directly (`.TCPSocket`,
`.UDPSocket`, `.TCPServerSocket`).

With spoon there is nothing to install or copy: the helper gives out its own script at
`/direct-sockets.js` (bundled build only), and core puts it at an address that is the
same on every machine ([core](../core/README.md)):

```html
<script src="http://[2001:20::1]/direct-sockets.js"></script>      <!-- an http page -->
<script src="http://localhost:7100/direct-sockets.js"></script>   <!-- an https page: Chrome asks first -->
```

On a computer without it the script does not load: check for `window.TCPSocket`. Loaded
over `https`, it connects by `wss` to the host it came from, at `/sockets`.

## Security model

Exposing raw TCP/UDP to web content is exactly what the Direct Sockets standards
process judged too dangerous for the open web — it enables SSRF, local-network
scanning, DNS-rebinding, cross-protocol attacks, and using the browser as a proxy.
That's why the spec confines the API to Isolated Web Apps.

This project lifts that restriction *without* reintroducing those threats by
**confining destinations to an overlay**. Two layers, both pluggable:

- **`authorize(ctx)`** — gates the WebSocket connection (origin / remote address).
  Default: allow. (Origin-gating is opt-in; see [Limitations](#limitations).)
- **`socketPolicy(op, ctx)`** — gates every address-bearing operation
  (`connect-tcp`, `open-udp`, `send-udp`, `listen-tcp`, `join-group`). **Default:
  `orchidSocketPolicy`** (`overlaySocketPolicy` in overlay mode, which also
  allows the overlay's `ff15::/16` groups for UDP).

`orchidSocketPolicy` permits an operation **only** if every address it uses is a
literal IPv6 address in the ORCHIDv2 prefix `2001:20::/28`, and denies all
multicast joins. ORCHIDv2 addresses are cryptographically-generated, non-routable
*overlay* identifiers (RFC 7343), so a permitted destination can only be a
hash-bound overlay peer — never loopback, the LAN, cloud-metadata, or an arbitrary
public host. Validation is **literal-IPv6 only**: hostnames and IPv4 are rejected
outright, and no DNS resolution is performed, so there is no rebinding surface.

> **Overlay prerequisite:** ORCHIDv2 addresses only carry traffic if your machine
> runs an overlay (e.g. HIP, or a userspace router with a TUN device handling
> `2001:20::/28`) that assigns/routes them. **Without an overlay, ORCHID
> connections simply fail (no route) — which is safe, just non-functional.** The
> policy is the gate; routing is the overlay's job.

### Widening or replacing the policy

`isOrchidV2` and `orchidSocketPolicy` are composable building blocks — combine them
with plain `||`/`&&`, no allowlist configuration:

```js
import { createSocketServer, orchidSocketPolicy, allowAll, isOrchidV2 } from "@sockets/server";

// Allow the overlay PLUS one specific host:
await createSocketServer({
  socketPolicy: (op, ctx) =>
    orchidSocketPolicy(op, ctx) ||
    (op.type === "connect-tcp" && op.host === "10.0.0.5" && op.port === 8080),
});

// Fully unrestricted — dev/test only:
await createSocketServer({ socketPolicy: allowAll });
```

A denied operation rejects `opened` with a `NotAllowedError` DOMException carrying `code: "EPERM"`.

> **Do not bind to `0.0.0.0`.** The server defaults to `--host 127.0.0.1`. Binding
> the helper to a public interface combined with `allowAll` would expose raw socket
> access to your whole network — the LAN exposure the IWA restriction exists to
> prevent.

## Overlay mode: an address for each page

Started with `--core <url>` (or the `overlay: { core }` option), the helper
works with a local [spoon-core](../core) daemon, which runs the
ORCHIDv2 overlay, and gives each page **an address of its own**:

- **`::` is any address**: the page gets a new one, on its first socket operation,
  which goes when the page does. `opened.localAddress` tells the page what it is.
- **`generate()` is one to keep**, and the one thing here that is not in the standard:

  ```js
  localStorage.address ||= await TCPServerSocket.generate()   // or UDPSocket.generate()
  new TCPServerSocket(localStorage.address, { localPort: 7000 })
  ```

  It is text. The site may bind to it on any later visit, until its data is cleared.
  Another site asking for it, or a page asking for any address not its own, gets
  `NetworkError` code `EADDRNOTAVAIL`. A secret that goes with it is kept by the
  polyfill in the site's storage (`direct-sockets.addresses`); the daemon makes the key
  from site and secret, and nobody keeps a list. In a worker, which has no
  `localStorage`, it lasts only as long as the worker.
- **A page is at one address at a time**, since `TCPSocket` cannot say where from: the
  first made address it binds to, for everything it opens after that.
- The site is the WebSocket's `Origin` header (set by the browser; a missing
  or `null` one is refused). **A local program that is not a browser can forge
  it**, but not the secret.
- Default policy: `overlaySocketPolicy`, the ORCHIDv2 prefix plus the overlay's
  `ff15::/16` groups for UDP sends and `joinGroup`.
- A `TCPServerSocket` or bound `UDPSocket` is reachable at that address for as
  long as it lives, because it is bound there: the daemon sees programs listening
  at its addresses, and the helper asks for nothing. `joinGroup` joins as that
  address. The page's address and its groups are held under one held-open
  session with the daemon, so they end when the socket, the page or the helper
  does, `kill -9` included.
- A made address with no sockets for a minute is let go of, until it is asked for
  again. One site may use 8 at once, the machine 16; more gives `EBUSY`.
- **Failures carry a stable `code`**: `NO_HELPER` (the polyfill cannot reach the
  helper, or lost it), `NO_DAEMON` (the helper cannot reach the daemon, or lost
  it: the page's connection is closed with WebSocket code 4001), `EBUSY` (too many
  sites), and otherwise the system's errno (`ECONNREFUSED` is a refusal by the
  other end). **The polyfill reconnects**: a socket made after its connection to
  the helper failed opens a new one; sockets of the old one fail once, with that
  code.

See spoon-core's README ("Pages and origins") for why and how. `npm run bundle`
writes single-file builds (`bundle/helper.mjs`, `bundle/polyfill.mjs`, and
`bundle/direct-sockets.browser.js`, a classic script that installs the polyfill
in a page, helper URL from `globalThis.DIRECT_SOCKETS_URL`).

## API summary

### `@sockets/server`

```ts
createSocketServer(options?): Promise<SocketServer>
// options: { port?=7100, host?="127.0.0.1",
//            authorize?(ctx): boolean | Promise<boolean>,
//            socketPolicy?: SocketPolicy /* default orchidSocketPolicy */,
//            overlay?: { core: string; idleMs?: number } /* an address for each page */ }
// SocketServer: { port, url, close(): Promise<void> }

// Policy building blocks:
type SocketPolicy = (op: SocketOperation, ctx: SocketContext) => boolean | Promise<boolean>
isOrchidV2(address: string): boolean
isOverlayGroup(address: string): boolean   // ff15::/16
orchidSocketPolicy: SocketPolicy   // the secure default
overlaySocketPolicy: SocketPolicy  // overlay mode's default
allowAll: SocketPolicy
```

CLI: `sockets-server [--port N] [--host H] [--allow-all] [--core http://127.0.0.1:7300]`.

### `@sockets/polyfill`

```ts
createDirectSockets(options?): DirectSockets
// options: { url?="ws://localhost:7100" }
// DirectSockets: { TCPSocket, UDPSocket, TCPServerSocket, install(target?), close() }
```

## Development

Requires **Node ≥ 22**. npm workspaces; the dev loop runs on TypeScript source (no
build needed) via a `source` export condition.

```sh
npm install
npm test            # fast suite (multicast + packaging tests are gated/skipped)
npm run typecheck   # tsc --noEmit across src + tests for all packages
npm run build       # compile each package to dist/ (.js + .d.ts)

# Gated / heavier suites:
MULTICAST_TESTS=1 npm test                 # real multicast loopback delivery
npm run test:packaging                     # pack + install + run under bare node
npm run test:e2e                           # browser round-trip via Playwright + Chromium
```

CI (`.github/workflows/ci.yml`) runs typecheck + fast suite + packaging on Node
22/24, a browser e2e job, and a best-effort multicast job.

## Limitations

- **Dev-focused milestone.** Transport is plain `ws://localhost`; there is no TLS
  and no production connection-auth model beyond the `authorize` seam (which
  defaults to allow-all, so any origin can open a session — confinement rests on
  the socket policy). A token/consent/origin-allowlist model is future work.
- **How close to the spec**: `docs/conformance.md`, row by row, with what differs
  on purpose and what a polyfill cannot do. Errors are the spec's DOMExceptions
  (`NetworkError`, `NotAllowedError` for a destination outside the prefix,
  `InvalidStateError`), with the helper's reason kept as an own string `code`.
- **ORCHID bound-mode** (`listen`/bind to a local ORCHID address) requires the
  overlay to have assigned that address locally, and outside overlay mode needs
  the socket's IPv6 family selected explicitly. In overlay mode the helper picks
  the address and the family.
- **Two tabs that listen on the same port** (at one made address): the second
  listen fails with `EADDRINUSE`; seen to take the helper down with it once on the
  author's Mac. Left as it is, by the author's word.
- **Low ports.** The spec refuses `TCPServerSocket` ports below 32678 with
  `NotAllowedError`; the polyfill does not (a page's address is its own). Below
  1024 the system refuses an unprivileged helper: `NetworkError`, `EACCES`.

## References

- W3C/WICG Direct Sockets — <https://wicg.github.io/direct-sockets/>
- Cap'n Web — <https://github.com/cloudflare/capnweb>
- RFC 7343, ORCHIDv2 (`2001:20::/28`) — <https://www.rfc-editor.org/rfc/rfc7343.html>
