# Conformance: the polyfill against the Direct Sockets spec

What `@sockets/polyfill` (with its helper) does, measured against the WICG Direct
Sockets draft at <https://wicg.github.io/direct-sockets/> as read on 2026-12-16.
Every row says where the evidence is. "Tested" means a test in this repository
checks it; "live" means it was also seen in installed Google Chrome and in
Playwright's WebKit, with this repository's own helper in overlay mode and the
running daemon (see the end).

Status:

- **conforms**: as the spec says.
- **deliberate**: differs on purpose; the reason is given.
- **polyfill**: differs because a script and a local helper cannot do it.
- **spec gap**: the spec's text is unclear or contradicts itself; the choice made is given.

Test files: `C` = `direct-sockets/test/conformance.test.ts`; `E` =
`direct-sockets/e2e/bundle.e2e.ts` (the minified bundle in Chromium and WebKit);
`S` = `server/test/spec-options.test.ts`; `O` = `server/test/overlay.test.ts`;
`W` = `test/wire-compat.test.ts`.

## Constructors and options

| What | Spec | Here | Status | Evidence |
|---|---|---|---|---|
| Argument count | `TCPSocket` needs 2, `TCPServerSocket` 1 | TypeError | conforms | C, E |
| `[EnforceRange]` members (ports, buffer sizes, `keepAliveDelay`, `backlog`, `multicastTimeToLive`) | TypeError for NaN, infinities, out of range | same | conforms | C, E |
| `TCPSocket` `remotePort` | plain `unsigned short` (no EnforceRange): taken modulo 2^16 | same: `65536 + p` connects to `p` | conforms | C |
| `dnsQueryType` | enum `"ipv4"`/`"ipv6"`, else TypeError | same | conforms | C |
| Options not an object | TypeError | same | conforms | C |
| Dictionary members read in IDL (lexicographic) order | WebIDL | same | conforms | not tested |
| TCP: `keepAliveDelay` < 1000, `sendBufferSize` or `receiveBufferSize` 0 | TypeError, synchronously | same | conforms | C |
| UDP: only one of `remoteAddress`/`remotePort`; `localPort` 0 or without `localAddress`; `localAddress` with connected mode, or not an IP address; no mode; `dnsQueryType` in bound mode; `ipv6Only` in connected mode or with `localAddress` other than `::`; buffer sizes 0 | TypeError, synchronously | same, in the spec's order | conforms | C |
| Server: `localAddress` not an IP address; `localPort` 0; `backlog` 0; `ipv6Only: true` with an address other than `::` | TypeError, synchronously | same | conforms | C, E |
| A constructor that throws | makes no socket | opens no connection to the helper either | conforms | C |
| Permissions Policy `direct-sockets`, `direct-sockets-multicast`, `local-network`, `loopback-network` | NotAllowedError (sync) or InvalidAccessError (on `opened`) when not allowed | not checked | polyfill: a script cannot read a document's permissions policy for features its browser does not know | — |
| `[SecureContext, IsolatedContext]` | only there | installed wherever the script runs | deliberate, for now: see "Questions" in the draft. Pages here are `http://localhost` or `*.localhost`, secure contexts in Chrome and WebKit (checked live) | E (annotation) |
| `Exposed=(Window,DedicatedWorker)` | those globals only | wherever the script is loaded | polyfill | not tested in workers |
| TCP `sendBufferSize`, `receiveBufferSize` | set on the socket | checked, then ignored | polyfill: Node has no SO_SNDBUF/SO_RCVBUF for TCP sockets | — |
| `keepAliveDelay` | Linux: `TCP_KEEPIDLE` and `TCP_KEEPINTVL` | Node's `setKeepAlive(true, delay)`: the idle time only | polyfill | — |
| `noDelay`, `backlog`, server `ipv6Only`, TCP `dnsQueryType` | as named | passed to the system | conforms | S (ipv6Only) |
| UDP socket family | the system's | IPv6 when the address given is IPv6 (or `ipv6Only`, or `dnsQueryType: "ipv6"`) | conforms | S |

## Destinations and addresses

| What | Spec | Here | Status | Evidence |
|---|---|---|---|---|
| Where a socket may connect, listen or send | anywhere, with `local-network`/`loopback-network` gating private and loopback space | **only** ORCHIDv2 `2001:20::/28` (and `ff15::/16` groups for UDP in overlay mode); everything else rejects `opened` with **NotAllowedError**, `code` `EPERM`. Hostnames are refused, never resolved | deliberate: the whole point (README, "Security model") | C, E, live |
| The error for that refusal | (no such rule) | NotAllowedError, asynchronous, on `opened` | deliberate. The nearest spec rules are asynchronous too: LNA gating rejects with InvalidAccessError, the low-port rule with NotAllowedError. Which name a standard would use is a question for the draft | C, E |
| Local address (overlay mode) | what the system gives | `localAddress` `::` gives the page an address of its own for as long as it is open. An address this site had made by `generate()` gives that one, and then the page's other sockets (`::`, connected) come from it too, since `TCPSocket` cannot say where from. Any other rejects with NetworkError `EADDRNOTAVAIL`. `opened.localAddress` tells the page its address | deliberate | O, live |
| `TCPServerSocket.generate()`, `UDPSocket.generate()` | not there | static; resolves with a new address for the page's site, as text, to bind to then or on a later visit, until the site's data is cleared | **our one addition** (compare `RTCPeerConnection.generateCertificate`) | O, live |
| An embedded page of another site | refused (`direct-sockets` policy, default `self`) | **not refused**: the helper sees a connection and its Origin, not a frame | a browser could, this polyfill cannot | live |
| `TCPServerSocket` port below 32678 | rejects with NotAllowedError (the text says 32678; 32768 may be meant) | **not refused**. The policy allows any port at the origin's own address, since nobody else has that address | deliberate | C |
| …but below 1024 | — | an unprivileged helper is refused by the system: NetworkError `EACCES` (macOS, at an overlay address, seen live; Linux refuses likewise by default, not tried here). So "an origin's port 80 is its own" holds as policy, not in practice, unless the helper is allowed low ports | polyfill / OS | live |
| Source-specific multicast in overlay mode | supported | refused with NotAllowedError `EPERM` (the overlay's groups are any-source). Was: silently joined as any-source if a policy let it through | deliberate | O, live |

## Errors

| What | Spec | Here | Status | Evidence |
|---|---|---|---|---|
| Failure types | DOMException `NetworkError`, `NotAllowedError`, `InvalidStateError`; `TypeError` | the same, `instanceof DOMException` (and so of `Error`) | conforms | C, E, live |
| `opened` rejected | `closed` rejected with the same | same object | conforms | C |
| `.code` | DOMException's legacy numeric `code` (NetworkError 19) | errors from the network, the helper or the connection to it have an **own `code` property, a string**: the system's errno (`ECONNREFUSED`, `EADDRINUSE`, `EACCES`, `EADDRNOTAVAIL`...), `EPERM` (outside the prefix), `EBUSY` (too many sites), `NO_HELPER`, `NO_DAEMON`; `undefined` if there is none. It shadows the numeric getter on those errors. Errors the polyfill raises itself (InvalidStateError, TypeError) have no own `code` | deliberate extension: apps act on it (Fantasary's `explain`, the example page) | C, E, W |
| Messages, stacks | implementation-defined | the helper's message, prefixed with the code | — | — |

## close() and the life of a socket

| What | Spec | Here | Status | Evidence |
|---|---|---|---|---|
| `close()` before `opened` resolves, or after it rejected | rejects InvalidStateError | same | conforms | C, E, live |
| `close()` after `closed` settled | returns `closed` | same | conforms | C |
| `close()` with the readable or writable locked | rejects InvalidStateError; the socket stays open | same | conforms | C, E, live |
| `close()` otherwise | cancels the readable, aborts the writable, returns `closed` | same | conforms | C |
| When the socket closes | when both streams are closed or errored ("handle closing"), whoever ended them | same: then the helper is told to close it. Cancelling a held reader and aborting a held writer closes the socket | conforms | C, live (closed, then the same port bound again) |
| `closed` | resolves, or rejects with an errored stream's error | same | conforms | C |
| Aborting the writable (as `close()` does) | errors the writable with the abort reason, so read literally `closed` would reject with `undefined` | a graceful end: `closed` resolves | spec gap: the literal reading would make every `close()` reject | C |
| The socket itself fails (reset, the helper or its daemon goes) | errors the stream that saw it | errors both streams with that NetworkError; `closed` rejects with it | spec gap: otherwise `closed` would wait for a write that may never come | reconnect and disconnect tests |
| `TCPServerSocket` `closed` on error | the prose says rejected; the algorithm always resolves | rejected | spec gap | — |
| A connect in progress | cannot be abandoned (`close()` rejects) | same | conforms | C |

## Streams

| What | Spec | Here | Status | Evidence |
|---|---|---|---|---|
| TCP readable | a byte stream: default and BYOB readers | a byte stream (falls back to a default stream on an engine without them; Chrome, WebKit and Node have them) | conforms | C, E, live |
| Peer's FIN | closes the readable; the writable stays usable | same (the helper keeps the socket half-open for new pages; old pages keep Node's default, where the FIN ends both) | conforms | C, S |
| Closing the writable | a shutdown for writing; resolves when done | same, when this side's end is sent, not when the peer ends (Node's `Duplex.toWeb` would wait for the peer) | conforms | C, S, live |
| Writes | any BufferSource, copied; anything else TypeError (a SharedArrayBuffer is not one: no `[AllowShared]`) | same | conforms | C |
| Chunks read | fresh `Uint8Array`s | copies | conforms | C |
| Accepted connections | `TCPSocket` objects | `instanceof TCPSocket`; `opened` resolves after one round trip to the helper, so a `close()` made at once is refused (InvalidStateError) where a browser's would not be | conforms, with that timing difference (polyfill) | C, E, live |
| UDP connected mode | messages carry only `data`; writing `remoteAddress`, `remotePort` or `dnsQueryType` is a TypeError | same | conforms | C |
| UDP bound mode | messages carry `remoteAddress`, `remotePort`; a write without them is a TypeError | same | conforms | C |
| UDP bound mode, per-message `dnsQueryType` | picks the record type when `remoteAddress` is a name | checked (enum), then dropped: names are refused under the prefix policy, and the helper does not resolve per message | deliberate | — |
| UDP `opened` | bound: no remote fields; `multicastController` only in bound mode | same (members absent, not `undefined`) | conforms | C |
| Message not a dictionary, `data` not a BufferSource | TypeError | same | conforms | C |
| High-water marks, task timing | implementation-defined; tasks on the socket's task source | data crosses a loopback WebSocket to the helper; backpressure passes through Cap'n Web | polyfill | — |

## MulticastController

| What | Spec | Here | Status | Evidence |
|---|---|---|---|---|
| Interface | exposed, not constructible | global `MulticastController`; `new` throws TypeError | conforms | C, E |
| `joinGroup`: group not an IP or not multicast; `sourceAddress` not an IP, multicast, loopback, unspecified, or of the other IP version | TypeError | same | conforms | C |
| Joining twice (same group and source), or while joining | InvalidStateError | same | conforms | C |
| `leaveGroup` of one not joined, or while leaving | InvalidStateError | same | conforms | C |
| After the socket closed | InvalidStateError | same | conforms | C |
| `joinedGroups` | FrozenArray: strings for any-source, `{groupAddress, sourceAddress}` for source-specific | frozen, the same object until it changes | conforms | C, live |
| Groups in overlay mode | any multicast group | `ff15::/16` only, others NotAllowedError `EPERM` | deliberate | O |

## The interfaces

| What | Here | Status | Evidence |
|---|---|---|---|
| `name`, `length` (2, 0, 1), `Symbol.toStringTag` | as WebIDL, also in the minified bundle | conforms | C, E |
| `opened`, `closed` | enumerable getters on the prototype, no setter; assigning throws in strict mode; a getter on a foreign object throws TypeError | conforms | C, E |
| `close`, `joinGroup`, `leaveGroup` | enumerable prototype methods; `length` 0, 1, 1 | conforms | C, E |
| Globals | non-enumerable, writable, configurable; a browser's own are left alone | conforms | C, E |

## What a page written for the old polyfill will notice

Only pages that take the new script; pages carrying their own old copy are unaffected.

1. **`close()` refuses while a reader or writer is held**, and before `opened`
   resolves (InvalidStateError). A page that ignores that rejection now leaves the
   socket open. End a socket by cancelling its reader and aborting (or closing)
   its writer, or release them and call `close()`.
2. **`closed` settles when both streams are done**, not when the helper's socket
   closes. After the peer ends, `closed` waits until the page closes its writable.
   A socket failure (reset, `NO_HELPER`, `NO_DAEMON`) still rejects it at once.
3. **After the peer's FIN the writable still works** (half-close); before, Node
   ended it.
4. **Bad options throw at once** (TypeError) instead of failing `opened` later,
   and some that used to work are refused: `localPort: 0`, `backlog: 0`, `ipv6Only`
   with an address other than `::`, `dnsQueryType` on a bound UDP socket, a UDP
   `localAddress` that is not an IP address.
5. **Errors are DOMExceptions** with the spec's names (`NetworkError`,
   `NotAllowedError`, `InvalidStateError`); before, the name was lost and was `Error`.
   `.code` is unchanged for errors from the network or the helper.
   InvalidStateError has no own `code` (its legacy numeric one, 11, shows).
6. **Connected UDP**: messages read carry only `data`; writing `remoteAddress`,
   `remotePort` or `dnsQueryType` is a TypeError and errors the writable.
7. **Bound UDP**: `opened` has no `remoteAddress`/`remotePort` keys.
8. **`joinedGroups`** is frozen; a second join of the same group is an
   InvalidStateError (overlay mode said `EALREADY` before); leaving a group not
   joined is an InvalidStateError.
9. **Accepted sockets are `TCPSocket`s** and follow the same `close()` rules.
10. **Globals are not enumerable**, and `MulticastController` is one more.
11. **The helper**: connected UDP sockets outside overlay mode are no longer bound
    to `127.0.0.1`; a source-specific join in overlay mode is refused even under a
    permissive policy.

## Wire compatibility

The helper's RPC surface is unchanged; one option was added (`halfOpen`, sent by
the new polyfill only). Pages already published carry the polyfill as it was at
commit 5934266 (`test/fixtures/`). Tested against today's helper, in Node (W) and
in Chromium and WebKit (E): TCP round trip; `close()` with both streams locked
still closes (that old polyfill's behaviour, kept for it); refusals keep their
`code` (`ECONNREFUSED`, `EPERM`); accept; UDP connected and bound.

## Web Platform Tests

`wpt/direct-sockets/` exists (3-Clause BSD). It has loopback echo tests for TCP and
UDP, a multicast test, a permissions-policy test and a popup brand-check test, and
runs only in a Chromium virtual suite with `--isolated-context-origins`. None of
it can pass here unchanged: the echo tests open sockets on `127.0.0.1`, which the
default policy refuses by design, and the permissions-policy test expects a
synchronous NotAllowedError the polyfill cannot give. With `--allow-all` the echo
tests could be ported. They have no IDL tests and no option-validation tests,
which is why this repository has its own (C). Nothing was copied from WPT.

## Live check (2026-12-16)

Installed Google Chrome (Playwright `chrome` channel) and Playwright WebKit, a page
at `http://localhost:8091` with the bundle, this branch's helper on `127.0.0.1:7191`
in overlay mode, the running daemon as a client. Both browsers gave the same:
the origin's ORCHID address; join `ff15::1:2:3`; source-specific join NotAllowedError
`EPERM`; `close()` with locks InvalidStateError; after cancel and abort the same
UDP port bound again; `TCPServerSocket` at the origin's address, reached by the page's
own `TCPSocket`, accepted socket `instanceof TCPSocket`, read with a BYOB reader;
port 80 NetworkError `EACCES`; `127.0.0.1` and `fd00::1` NotAllowedError `EPERM`;
`isSecureContext` true. The helper was stopped afterwards and the daemon let go of
the origin.
