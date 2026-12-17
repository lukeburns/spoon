# core

## What this is

A small daemon that gives a machine one IPv6 address, made from its key, and lets
any other machine running it reach that address knowing nothing else. It opens one
tunnel, announces itself on the Hyperswarm DHT under a topic derived from its
address, and looks other addresses up there the first time a packet is sent to
them. Packets from others are let in only as replies, pings, to ports you have
opened, or to a port a program listens on at exactly this machine's address (see
"Ordinary sockets"); a closed port refuses as a kernel would. Nothing is ever
passed on to a third machine. A program that joins an
IPv6 multicast group on the tunnel is put in touch with every other machine whose
programs joined the same group, which is how `examples/find.js` finds peers by a
word using nothing but UDP. A machine may also hold a few more addresses, each
from a key of its own ("contexts", below). An ordinary web page can have sockets
on it too, through the Direct Sockets polyfill of `@sockets`, each page
with an address of its own ("Pages and origins", below). It is a new start beside the existing overlay
(`overlay/index.js`), shares no code with it, and is not used by spoon yet.

## Files

| file | lines | what |
|---|---:|---|
| `lib/address.js` | 65 | key → address, topic word → group address, the DHT topics; text ↔ bytes |
| `lib/packet.js` | 163 | read an IPv6 packet through its extension headers; read the kernel's membership reports; build the membership query, the group hello, and a closed port's RST and port unreachable |
| `lib/seal.js` | 94 | packets between peers sealed with keys agreed over the reliable stream; replay window |
| `lib/filter.js` | 207 | what may come in: replies, ping, ICMP errors, opened ports, conversations a listener let in; the two conversation tables; counts what is turned away. Ports, conversations and group openings are kept per local address |
| `lib/listeners.js` | 138 | which programs listen at exactly one of this machine's addresses, read from `/proc/net` or `netstat` only when asked, at a bounded pace |
| `lib/core.js` | 463 | one context's logic: peers, lookups, groups, the two packet paths, asking about listeners, refusing, idle sweeping, state |
| `lib/contexts.js` | 250 | one Core per context on the one tunnel: packets to the context they are from, the shared filter, listeners and bounds, add, remove and linger; who holds each port, group and context (the API, or a session) |
| `lib/control.js` | 143 | loopback HTTP API and who is refused; sessions (held-open requests) |
| `lib/power.js` | 135 | the switch: the network made and closed on request, what was asked kept on disk, 409 while off |
| `lib/limits.js` | 63 | every number core chose, in one place |
| `lib/key.js` | 36 | the key pair on disk (0600); a context's key from it and a label |
| `lib/tunnel.js` | 25 | open the tunnel (`interface/`) and its two routes |
| `lib/here.js` | 38 | `2001:20::1`, "the spoon here" on every machine: port 80 there is the page helper's (below) |
| `lib/logs.js` | 24 | the installed service's log files kept under 1 MB each (`SPOON_CORE_LOGS`, set by `install/mac`) |
| `bin/spoon-core.js` | 159 | `start`, and the client commands |
| **daemon logic** | **1974** | the fourteen files above (1945 before the installed service's logs, 1791 before the switch, 1479 before ordinary sockets, 1313 before pages, 1144 before contexts) |
| `lib/page.html` | 261 | the page, one file, no build |
| `examples/find.js` | 77 | find others by a word, and exchange lines, with `dgram` only |
| `examples/page/` | 236 | the same from a web page, with the standard `UDPSocket` only: `index.html`, `page.js`, `group.js` (the group rule, with a one-chunk blake3); and `direct-sockets.js`, `@sockets`' polyfill as built by its `npm run bundle` (62 kB, one line) |
| `dev/page.js` | 56 | serve the page on two ports (two origins) and start the helper; no root |
| `dev/loop.sh`, `ctl.sh`, `tools.js`, `view.js`, `web.js`, `compose.view.yml` | 473 | the loop; `web.js` is a page in Node (the real polyfill, with an explicit Origin) |
| `test/*.js` | 2138 | 123 tests, 682 assertions; fakes for the swarm and the tunnel (the far end of each fake connection runs a real `seal.js`) |

The order to read in: `address.js`, `packet.js`, `filter.js`, `seal.js`, `core.js`, then `contexts.js`.

## Running it

```sh
sh overlay/core/dev/loop.sh          # everything: about three minutes, ends "all checks passed"
sh overlay/core/dev/loop.sh unit     # unit tests only, in a container
sh overlay/core/dev/loop.sh view     # start a and b; a's page at http://localhost:7300/
sh overlay/core/dev/loop.sh down
(cd overlay && npx brittle 'core/test/*.test.js')   # unit tests here, no container
```

The pages section needs `@sockets` (branch `orchid-contexts`, installed) next to
`@spoon`, or `SOCKETS_DIR`: the loop builds the helper and the polyfill there
with its esbuild, on this computer's `node`, and copies them into the containers.
The loop uses the two containers of `spoon/dev/linux/compose.yml` (same project,
same volumes, so nothing is installed twice) and never starts the old daemon. Do
not run it at the same time as spoon's own loop: both recreate `a` and `b`.

The page is served on the daemon's loopback only, which inside a container is not
your loopback. `loop.sh view` adds `dev/compose.view.yml` (publishes one port to
this computer's `127.0.0.1`) and runs `dev/view.js` in container `a`, a ten-line
forwarder to the daemon. That forwarder exists to step around the "this machine
only" rule for a container; do not use it anywhere else. Without it:

```sh
C="docker compose -f spoon/dev/linux/compose.yml"
$C exec a curl -s http://127.0.0.1:7300/api/state
$C exec a sh /work/overlay/core/dev/ctl.sh state peers     # or: open tcp 8080, join garden, ping <address>
$C exec a tail /tmp/core.log
```

The API, all on `127.0.0.1:7300`: `GET /api/state`; `POST /api/open` and
`/api/close` `{proto, port, address?}` (the main address if none); `POST /api/join` and `/api/leave` `{topic}` or
`{group}`, and `address?` (the context that joins; the main one if none); `POST /api/context` `{label}` (makes the context, or finds it, and
answers `{label, address, key}`), `/api/context/release` `{label}` and `/api/context/remove` `{label}`;
`POST /api/session`, a request held open (see "Pages and origins"), whose first line is
`{"session": id}`; open, close, join, leave, context and release take `session?`; `POST /api/ping` `{address}` (an address, or a key in z32 or hex; one
at a time, 429 while one is under way).
`state.filter.listening` (and each context's `listening`) lists what programs
listen on at that address, from a look at the system taken after the request came;
`state.refused` counts refusals sent, `state.listeners.reads` the looks. Errors
answer `{error, code?}`; a full machine's code is `FULL`.
`state.events` is a bounded list, newest first, of `{kind, ageSec, address?,
proto?, port?, topic?}` with kinds `arrived`, `quiet`, `came`, `opened`, `closed`,
`entered`, `left`.

On a real machine: `sudo node overlay/core/bin/spoon-core.js start`, then open
`http://127.0.0.1:7300/`. I could not run that on the Mac (no root); see
"What is not here".

## Contexts

A machine has its main context (the key in `$SPOON_CORE_HOME/key` and its
address) and may hold up to 16 more, each named by a label: `spoon-core context
garden` prints its address and key. A context's key is derived from the main
secret seed: its seed is `blake3(spoon/core/label/v1 ‖ label)` keyed by the main
seed. So the same label gives the same address after a restart, and nobody without
the seed can compute it, from the main key or otherwise. Its address is made from
its key exactly as the main one's is, so "an address is the hash of the key a
connection proved" still holds.

Each context is a `Core` of its own (`contexts.js`): its own Hyperswarm, with its
own key, announcing its own address and dialling with that key, so a peer that
meets one context never sees the key of another. The swarms share one DHT node.
The tunnel carries every context's address; the others are added deprecated
(`preferred_lft 0`), so the main address stays the source of anything a program
does not bind elsewhere, and a program that wants a context binds its address. A
packet leaving the tunnel goes to the context whose address is its source; one
arriving on a context's connection gets in only if it is for that context. Peers,
lookups, conversations and open ports are per context (`open tcp 80 <address>`
opens it there only), but the bounds (64 peers, 16 lookups, 4096+4096
conversations, 64 open ports) are for the machine: the contexts share one filter
and count each other's peers and lookups, and a full machine puts out a stranger
of any context. Each context joins groups as itself (`/api/join` with its
`address`): its own rendezvous, hellos and members, and its datagrams to the
group go to its members only. Two contexts of one
machine talking to each other never reach core: the kernel delivers locally.
`state.contexts` lists each with its peers, lookups and open ports; the main
context's are where they always were. `spoon-core context-remove garden` takes it
away: its address, announcement, connections and open ports.

What it costs, and what it does not hide:

- **Labels are not kept across restarts.** The address comes back when the label is
  asked for again; until then it is unreachable. Nor are their open ports.
- **Contexts of one machine can be linked.** They announce from the same DHT node,
  so with the same IP address and port in their DHT records, and anyone who talks
  to two of them sees the same IP address. Separate keys stop a peer from learning
  another context's key or address from the connection; they do not stop it from
  guessing that two addresses are one machine. A DHT node per context would remove
  the first link and not the second.
- **Each context is one more announcement** on the DHT (refreshed every few minutes
  by Hyperswarm, as the main one is), one more server key on the shared DHT node,
  and its own connections: a peer that talks to three contexts of a machine holds
  three connections to it, each with its own handshake and seal.
- **Memory**: about 2 MB of resident memory per context, measured once in the loop
  (b's daemon: 83 196 kB before making two contexts, 87 180 kB after, with one
  peer each). The loop prints it every run.

Provisional, my choices: the label is any text of 1 to 64 bytes; the context
string `spoon/core/label/v1`; 16 contexts at most (`MAX_CONTEXTS`); the shared DHT
node is handed to a context's swarm behind a proxy whose `destroy()` does nothing,
because Hyperswarm's `destroy()` destroys its DHT; one `Core` per context rather
than one `Core` that knows every context (that would have keyed every table by
local and remote address together and touched most of `core.js`; this way
`core.js` changed in 9 lines). The page lists contexts and nothing more; making one
is the CLI's or the API's. Adding an address on macOS (`ifconfig … alias
pltime 0`) was not run.

## Pages and origins

An ordinary web page uses the standard Direct Sockets API (`TCPSocket`,
`UDPSocket`, `TCPServerSocket`) through `@sockets`' polyfill and its local helper,
started in overlay mode: `sockets-server --core http://127.0.0.1:7300`. Code
written to the API runs unchanged; `generate()` is the one thing added.

- **An address for each page**, and any its site had made to keep (`generate`,
  `../sockets/README.md`). The site is the `Origin` header of the page's WebSocket to
  the helper, which a browser sets and a page cannot; a missing or `null` one is
  refused. On the first socket operation (not on page load) the helper asks this
  daemon for the context labelled `web:~` and a hash of the origin and a secret, so no
  web page can be a label a native program chose; the same secret gives the same
  address after any restart. The origin goes along, for the status page.
  **A local program that is not a browser can send any `Origin`**; the helper cannot
  tell.
- **The script, with no DNS**: `http://[2001:20::1]/direct-sockets.js`. That address is on
  every machine's tunnel and means the spoon on it; it can be nobody's, being in the
  group (OGA id 0) that HIP reserves. Core, which is root, takes port 80 there and
  passes the bytes to the helper unread. It is not announced, and what a peer sends to
  it is dropped. Chrome counts it as a public address, so a plain `http` page may use
  it with no prompt, where `localhost` is refused; an `https` page may not (mixed
  content) and needs `http://localhost:7100/direct-sockets.js` and Chrome's permission.
  While spoon is off, a request there goes out to the network, which could answer it.
- **Destinations**: the prefix, and for UDP the `ff15::/16` groups. Nothing else:
  no loopback, LAN, IPv4 or hostname (refused with `EPERM` before any socket is
  made). Destinations are not rewritten.
- **Listening opens the port**, at that origin's address only, because the
  socket is bound to exactly that address ("Ordinary sockets"): a
  `TCPServerSocket`, or a bound `UDPSocket`, is reachable for as long as it
  lives. The helper asks the daemon for nothing to make it so.
- **Tied to the page's life, and the helper's.** A socket closes when the page
  closes it, when the page goes (its WebSocket closes, or the helper's heartbeat
  finds it dead), or when the helper goes. The helper holds one *session*: a
  request to `POST /api/session` that it keeps open. Every group and
  context it asks for is held under it, and when that connection closes the
  daemon lets go of all of it. A helper that is killed (`kill -9` included) has
  its connections closed by the kernel, so nothing outlives it; no timers, no
  heartbeats between helper and daemon. The context lingers two seconds after
  that, so the kernel's FIN or RST for each of the page's connections reaches the
  peer ("Goodbye"). If the daemon goes, the helper closes every page connection
  with code 4001 (the polyfill's `NO_DAEMON`) and starts a new session on the
  next socket operation; the polyfill makes a new connection for the next socket.
- **Bounds.** Web contexts share the daemon's 8 with native ones. An origin with
  no sockets for a minute lets go of its context; when the daemon is full the
  helper first lets go of origins that have no sockets, and otherwise the page
  gets `NetworkError` `EBUSY` (the daemon's `FULL`) "too many sites are using the overlay on this
  machine at once". A session can let go only of what it holds: a native label
  is never released by a page (if a native program also asked for a `web:`
  label, it stays).
- **Groups.** `multicastController.joinGroup(g)` on a bound `UDPSocket` joins
  `g` as the origin's address: the helper asks the daemon (`/api/join` with the
  address) *before* the kernel join, and leaves in the kernel *before* telling
  the daemon. The main context joins a group on the kernel's MLD report only if
  no other context is in it (or main was asked, or was already in), so the
  report the page's join causes does not draw the machine's main address into
  the group. Sends to the group go out with the origin's address. A socket bound
  to a unicast address hears no group datagrams on Linux, and one bound to `::`
  sends from the main address, so the helper gives each joined group a second
  socket bound to the group address itself, on the same port: it hears that
  group and no other. That is also the filter for the next point.
- **Linux hands a socket every group joined on the interface** (any socket bound
  to `::` on that port). A page's sockets are never bound to `::`, so one origin
  does not hear another's groups; a native program bound to `[::]:p` still hears
  every page's groups on port `p`, as before. Node does not expose a datagram's
  destination address; binding to the group was the simple way.
- **This machine's own addresses.** What a page sends to them stays in the kernel
  (on macOS it passes through the daemon, which hands it straight back, before any
  filter) and never meets the filter, so the helper holds a page to the ports the
  daemon has open or sees a program listening on at that address (its state's
  `open` and `listening`), and other pages' sockets: anything else refuses (TCP), or
  is lost (UDP). A group's datagram is looped back here only if its port is open or
  listened on here. Native
  programs are not held to this: they can reach the machine's services anyway.

Try it (`examples/page/`): `node core/dev/page.js` serves the page at
`http://localhost:8001/` and `:8002/` (two origins, two addresses). With spoon
started by `npm start` at the root (which runs the helper), add `NO_HELPER=1`;
otherwise it starts a helper of its own on 7100. Type a word and join; `node overlay/core/examples/find.js
<word>` on another machine (or this one) finds it, and lines typed on either side
reach the other.

## On and off

One switch for the network (`lib/power.js`). The process lives on with its
loopback API, its page, the key and what was last asked; **off** closes the tunnel
(and every address on it), the swarm with its DHT node, peers, lookups, groups,
contexts and sessions; **on** makes all of it afresh with the same key, so the same
address. `spoon-core off`, `spoon-core on`, or the page's button, or
`POST /api/power {"on": true|false}`: 202 while it changes, 200 if it already is so,
400 for any other body. What was asked is written to `$SPOON_CORE_HOME/wanted`
(0600, written whole, beside the key), so a restart comes back as it was left; a
machine never asked is on. While off, `open`, `close`, `join`, `leave`, `context`,
`release`, `remove`, `ping` and `session` answer **409** "the network is off".

- `state.power`: `{switch: true, wanted, now (off | starting | on | stopping),
  sinceSec, error}`. While not on, the state is only `power`, `address`, `key`,
  `program` ("spoon-core") and `version`. `parts` is not given: the core cannot
  honestly say whether the page helper (a process of its own) is up.
- **The last request wins.** One change at a time; one asked during it is taken up
  when it ends. Twenty quick switches end in the last one asked.
- **A network that will not start** (the tunnel will not open, say) leaves `now`
  off, `wanted` on, and the reason in `power.error`, until the next request; the
  process does not exit.
- **Sessions end at once**: the page helper's held request is closed, the helper
  closes its pages' connections with 4001 (`NO_DAEMON`), and a page's next socket
  tries again; once on, it works again by itself.
- **Ctrl-C** in any phase ends the process after the change under way; what was
  asked is not changed by it.
- `SPOON_CORE_TUNNEL=fake` runs the daemon with no tunnel and no root, to try the
  API, the page and the switch; `SPOON_CORE_DEBUG=1` adds `resources` (live timers
  and handles, by kind) and `heapKB` (after a collection, if run with
  `--expose-gc`) to the state. Measured in the containers: 30 cycles left open files
  (19) and live handles unchanged; over 100 more, with a collection at each look,
  resident memory stayed at 79 to 80 MB and the heap went from 9.5 to 9.7 MB.
  Without forced collections resident memory climbs (76 to 110 MB over 120 cycles)
  until V8 collects.

## Ordinary sockets

Each address is like a device of its own: core manages its network and nothing
above the socket. A program needs nothing of core's API.

- **Listening at exactly a spoon address opens the port.** A TCP listener, or a
  UDP socket bound to that address and not connected, is reachable there at that
  port; when it goes, the port is closed. **A UDP client's unconnected socket bound
  to the address counts as listening**: anyone may send to it. One that listens on
  the wildcard (`::`) never chose this network and is not reached; `spoon-core open`
  is still how to expose it. Core asks the system only when a packet comes that no
  opening or conversation admits (`/proc/net/tcp6` and `udp6` on Linux; `netstat
  -anlW -f inet6` on macOS, about 5 to 9 ms, no root), one look at a time and at
  most five a second, so a stranger's scan cannot make it read or start processes
  faster. A listener seen is believed for two seconds; a closed port only from a
  look begun after the packet came, so a program that has just started listening
  is not refused: the packet waits for that look (32 waiting at most, 4 from any one
  peer; past that, dropped). A conversation a listener let in is remembered like
  any other (the `came` table), so its later packets need no look, and it goes on
  after the listener closes: the kernel has the connection and decides. Several
  contexts share one lookup. `SO_REUSEPORT` and several sockets on one address
  and port are the kernel's business: any one listening counts.
- **A closed port refuses**, as a kernel would: a TCP segment gets a RST (RST|ACK
  to a SYN), a datagram ICMPv6 port unreachable quoting it, with checksums. Only to
  the peer whose connection proved the source, never to a group, never in answer
  to a RST or an ICMP error, never for an address that is not ours; at most 10 a
  second to one peer and 100 in all. It is sent on the peer's connection without
  making it a peer: it creates no conversation and cannot help a stranger stay.
- **Groups**: a datagram to a group gets in only at a port this machine speaks on
  in the group, an opened port, or one a program listens on at the group's own
  address or at our address in that group. A group is never answered.
- **A program speaking in a group from the main address** puts main in the group
  when another of this machine's addresses (a page's) is already in it: the kernel
  then sends no report of the program's join, and its datagram is the sign.
- **Goodbye.** Found in the containers: killing the helper ends its session and
  closes the page's sockets at the same moment, and the two race. When the daemon
  handled the session's end first it removed the page's context, and the kernel's
  FIN for the page's connections, leaving the tunnel from that address, found no
  context to carry it (counted as "wrong source"); the peer was told nothing and
  waited (fantasary: its 8 s of silence). Measured, a page holding a TCP connection
  to b, then `kill -9` of the helper: on `main`, b's end closed in 2 of 8 tries
  (116, 169 ms) and never, within 14 s, in 6. Now a context nobody holds stays two
  seconds, unlisted, with its address and connections: 8 of 8 closed in 111 to
  123 ms (with the linger set to 0, 7 of 8). The loop checks it. A program that ends on its own is the kernel's to announce, as before.
  Not told at once: peers of a machine whose daemon stops (its programs keep their
  sockets; the peer's next packet finds nobody, or, if the daemon is back, a
  refusal) or loses power; they wait for a timeout.

What a stranger with a connection can now learn or cause: which ports are closed
(a refusal) where before every port not opened was silent; which programs listen at
the address (they are reachable, which is the point); and, by timing, whether
something else was asked about recently. It can cause at most five looks at the
system a second (on macOS, five short `netstat` processes), and at most 10 refusals
a second to itself, 100 in all.

## Provisional choices

Everything below I chose; you did not. Numbers live in `lib/limits.js`, strings in
`lib/address.js`.

| choice | value | why | instead |
|---|---|---|---|
| OGA id (the 4 bits after the prefix) | `0xb`, so addresses read `2001:2b:…` | RFC 7343 has each use define its own hash ids under its Context ID; "b" is blake3 over an Ed25519 key | any nibble |
| address derivation | ORCHIDv2 as RFC 7343 lays it out: the middle 96 bits of `blake3(Context ID ‖ key)`, with a random 128-bit Context ID | the author chose to conform; the Context ID is not registered with IANA | a split into context and free bits, under a prefix of its own (as RFC 9374 did) |
| locate / group topic contexts | `spoon/core/locate/v1`, `spoon/core/group/v1` | keep the two kinds of DHT topic apart | one context |
| group address | `ff15:` + first 112 bits of `blake3(topic)`, no context string | as you specified; flags 1 = transient, scope 5 = site-local | a context string in the hash; scope 8 (organisation) |
| group scope works on Linux | yes, verified | with `ff15` the kernel keeps bytes 2–3 as given and picks the tunnel's global address as source (seen in a capture) | `ff12` (link-local) would use the `fe80` source, which core drops |
| how a join is noticed | the kernel's MLDv2 report on the tunnel (to `ff02::16`), parsed; plus `join`/`leave` by asking | verified on Linux 6.8: join = record type 4, leave = type 3, each sent twice, also on `kill -9` of the program | only explicit joins |
| keeping joins fresh | core writes an MLD general query into its own tunnel every third of the idle time; the kernel answers with what is still joined | a missed leave would otherwise keep a group forever; verified that the kernel answers | trust leave reports alone |
| group idle time | 90 s (`GROUP_IDLE_MS`): a program's group not re-reported is left; a member not heard from is forgotten | three missed queries/hellos | longer; it costs one tiny packet per member per 30 s |
| a group joined by asking | stays until asked to leave | a person asked for it | idle it out too |
| who is in a group | peers found on the group's topic, and peers that say so with a "hello": an IPv6 packet to the group with next-header 59 and no payload, repeated every third of the idle time | the side that was connected *to* cannot see which topic the other found it under; the wire stays "IPv6 packets only" | a control message on the connection's stream; inferring from the first data packet only |
| members counted in a group | 32; when full, a newcomer puts out a member known only by its hello before one found on the topic, the one heard from longest ago first; if all were found on the topic, the one heard from longest ago | the first version refused newcomers, and hellos renew a member for ever, so anyone with the word could fill the list and lock others out; now they can only make it churn | refuse a hello-only newcomer when all were found on the topic (the side connected *to* sees every newcomer as hello-only, so that is the same lockout) |
| knowing a group's address is enough to be in it | yes | the rendezvous topic is a hash of the address, as you specified | hash the topic word itself, keeping the address a public name and the word a secret |
| looking for a group's members | again after 4 s, 8 s, 16 s, then every 30 s; every 60 s with company. Between some networks only one side can start a connection (plain Hyperswarm: HOLEPUNCH_ABORTED one way, connected in a second the other), so the side that can must keep looking | two machines joining at the same moment each look before the other's announcement lands; Hyperswarm's own next look is 10 minutes later. Seen in the loop | announce first, look after; or accept the wait |
| what may go to a group | from the tunnel: UDP and ping, only to a group that is joined. From a peer: ping, and UDP only to a port this machine itself sent to that group on within the UDP time (renewed by its own sends, not by what comes in), or to an opened port | TCP has no meaning there; Linux hands a group datagram to every socket bound to its port, joined or not, so "in the group" must not mean "every UDP port open" | let a sender who has not joined send; let any UDP to a joined group in (the first version: anyone who knew the word reached every UDP port) |
| inbound ping | allowed (`ALLOW_INBOUND_PING`) | ping is how a person sees it works | closed like everything else |
| inbound ICMPv6 errors | all types below 128 allowed (`ALLOW_INBOUND_ICMP_ERRORS`), without checking they refer to a conversation of ours | "too big" and "unreachable" are needed; the check is 20 more lines | match the quoted packet against the flow table |
| other ICMPv6 from peers (router adverts, neighbour discovery, MLD) | always dropped | a peer must not be able to configure this machine | — |
| fragments, ESP/AH, a routing header with segments left, any protocol but TCP/UDP/ICMPv6 | dropped as "unreadable" | "if the upper-layer header cannot be found, drop"; a later fragment has none, so the first is useless too | reassemble; allow more protocols |
| reply tracking | TCP 2 h, UDP 2 min, echo 30 s since last packet. Conversations this machine started (only a TCP SYN starts one; a datagram answering one that came in is not one) and those that came in are kept in two tables of 4096, so what others cause never puts out what this machine started; at most 256 of either per remote address, that address's oldest put out first | long TCP idle is normal (ssh); a peer with any open port could otherwise fill one shared table and put out this machine's other conversations (the first version). Left as is: a TCP connection of ours whose entry lapsed is not re-made by a later packet; an answer to a datagram whose visit was already forgotten counts as ours | conntrack-like TCP state machine |
| a reply to something sent to a *group* | unicast UDP from a member of G to the port this machine sent to G from, within the UDP time of that send (replies do not renew it); from any port of theirs | one more entry in the same flow table; a responder may answer from any port | require the reply to come from the group port; not recognised (the first version) |
| open ports | to everyone, not persisted (`SPOON_CORE_OPEN` at start, or the API); at most 64 | smallest thing that works | persist; per-peer |
| listening opens | a TCP listener or unconnected UDP socket bound to exactly this address (or, for a group, to the group's address or ours); not the wildcard | the author's rule; binding the address is the program choosing this network | a wrapper command (rejected by the author); open on any listener |
| how listeners are known | asked of the system on a miss: `/proc/net` (Linux), `netstat -anlW -f inet6` (macOS); one look at a time, at most every 200 ms; a listener believed 2 s, a closed port only from a look begun after the packet; 32 packets wait at most, 4 per peer | no polling while nothing arrives, bounded under a scan, never refuses a program that has just begun to listen | `sysctl net.inet.tcp.pcblist_n` on macOS (0.2 ms, undocumented layout); poll; eBPF |
| a conversation a listener let in | remembered as a conversation that came in (TCP 2 h, UDP 2 min), so it outlives the listener | a server that stops accepting keeps its connections; the kernel decides | cut it with the listener |
| refusing | RST, or ICMPv6 port unreachable; to the proving peer only; not to groups, RSTs or ICMP errors; 10 a second per peer, 100 in all | "closed" was silence, so every client waited for a timeout | silence |
| a context let go | lingers 2 s, unlisted; asked again meanwhile, it stays; a full machine lets the oldest lingering one go at once | the last FIN of a killed helper's pages gets out | track sequence numbers and RST peers' flows ourselves |
| main in a group by speaking | a UDP datagram from main to a group another context is in joins main, as a report | the kernel reports nothing then | asked joins only (the terminal held a session for it) |
| closing a port | cuts connections and UDP exchanges already made to it through the opening (now with a refusal); not those a listener let in | one rule set, no per-connection state for inbound; the kernel's answers to them are not taken for conversations of ours (the first version took them so, and closing cut nothing) | let established ones finish |
| peers kept | 64; when full, a connection that is not a peer yet (nothing let in, nothing sent) is put out first, oldest first; only for one we dialled or are looking for is a peer put out, the one unheard-from longest; a stranger finding 64 peers is refused | bounds what strangers can make us hold, without letting a burst of new keys push out real, idle peers (the first version put out whoever was unheard-from longest, stranger or not) | refuse every newcomer (lets 64 strangers lock others out) |
| peer idle time | 5 min without an accepted packet from them | sending to someone who never answers does not keep them | count sent packets too |
| "a peer" in the state | someone we looked up, or met in a group, or sent to, or from whom a packet was let in | a stranger whose packets were all turned away is a connection, not a peer; it appears only under "Turned away" | list every connection |
| lookups | 16 at once, 15 s each, 8 packets held per address; started only by a packet that starts or continues a conversation of ours (not the kernel's answers to one that came in, echo replies, ICMP errors) | a TCP SYN and its first retries fit; a scan of the prefix cannot grow anything; a stranger who connects and goes cannot make the kernel's answers fill the table (the first version let it) | an ICMP "unreachable" back into the tunnel on timeout (not done: the sender just times out) |
| Hyperswarm `maxPeers` | twice core's own bound | so the swarm never refuses to dial for a lookup because the table is momentarily full | — |
| MTU | 1280 | the IPv6 minimum; a full packet becomes a 1396-byte UDP datagram at most (24 seal + 24 box + 20 UDX + 48 UDP/IPv6), under 1500 | larger, with path discovery |
| control port | 7300, `127.0.0.1` only | free on this Mac | a Unix socket (cannot serve a page to a browser) |
| refusals | 403 for a non-loopback peer, a Host that is not `localhost`/`127.0.0.1`/`[::1]` with the port, and for POST with an Origin other than its own or `Sec-Fetch-Site` other than `same-origin`/`none` | DNS rebinding and cross-site POST are the two ways a web page reaches a loopback API | a token |
| ping from the page | the system's `ping` (`ping6` on macOS), one echo, 20 s allowed, one at a time (429 otherwise) | no raw socket code; the first echo waits in the lookup queue, so one is enough | own ICMP |
| settable from outside | `SPOON_CORE_HOME`, `SPOON_CORE_PORT`, `SPOON_CORE_OPEN`, `SPOON_CORE_FILTER=off`, `SPOON_CORE_GROUP_IDLE_MS` (for the loop) | everything else is a constant on purpose | — |
| a web origin's label | `web:~` + base64url(sha256(origin, secret)); an older helper's `web:` + origin, or `web:#` + its hash | keeps pages out of the labels native programs choose; fits the label bound | raise the bound |
| an origin's idle time | 60 s with no sockets, then its context is let go | frees a slot without making a returning page wait | keep it while the browser runs |
| web contexts share the 8 | first come; a full daemon gives `EBUSY` | simplest; a native label is never evicted | reserve slots for native labels |
| port holders | counted per session; the API's hold is one, however often asked | two tabs of one site; the CLI's `close` must not need to be repeated | — |
| helper ↔ daemon | one held-open HTTP request per helper | the kernel closes it when the helper dies, whatever the cause | leases renewed on a timer |
| low ports for pages | allowed (the loop listens on 80) | asked for | the spec refuses `TCPServerSocket` ports below 32678 with `NotAllowedError`; not enforced |
| key file | 32-byte seed at `$SPOON_CORE_HOME/key`, 0600, directory 0700; a damaged file stops the daemon rather than being replaced | losing the key loses the address | — |

**Datagram encryption (design item 4): sealed by core, because the library's is not
enough.** `conn.send()` in `@hyperswarm/secret-stream` 6.9.1 boxes every datagram
(`node_modules/@hyperswarm/secret-stream/index.js:564-570`), but derives its keys
(`_setupSecretSend`, `:399-420`) from the Noise handshake *hash*, which is built only
from public inputs: the protocol name, the prologue, the responder's public key and
the two handshake messages. Anyone who saw the handshake and knows the responder's
key can open and forge every datagram. (An earlier version of this README said the
library's box sufficed; it does not.) The reliable stream's keys, from the Noise
split, are sound, so `lib/seal.js` uses that stream once: each side writes 32 fresh
random bytes on it, and each direction's key is `blake3` in key-derivation mode
(context `spoon/core/seal/v1`) over sender key ‖ receiver key ‖ sender's bytes ‖
receiver's bytes. Every packet is sealed with ChaCha20-Poly1305 (IETF), its nonce an
8-byte counter carried in front, never reused within a connection; the receiver keeps
a 1024-wide replay window, moved only by datagrams that open. Replays, forgeries and
datagrams that arrive before the keys are dropped and counted (`not sealed`,
`replayed`, `before keys`); up to 24 packets out are held until the keys are agreed
(`SEAL_HELD`). It costs 24 bytes a packet. Not interoperable with a core from before
this change: neither side's packets would open. `test/seal.test.js` shows the
finding against the real library over UDX on loopback: the handshake hash opens the
library's box, and what is inside does not open.

### A question for you, not a feature

`SPOON_CORE_FILTER=off` switches `filter.js` off as a whole: everything addressed
to this machine (from a peer whose key matches its source address) is handed to
the kernel, and the machine's own firewall decides. The checks in `core.js`
(source must be the connection's address, destination must be ours, nothing
passed on) are not part of the filter and stay. The question: should an address
be "closed unless opened" (today's default; a web server on port 80 needs
`open tcp 80` before a friend can see it), or "just an address" (run the server,
send the address, it works; and so does everything else listening on `::`)? The
page says which mode it is in. One unit test covers the switch; the loop runs
with the filter on.

## What is not here

- **Names and DNS.** No resolver, no names: addresses and keys only.
- **Drives, and spoon's page sockets** (`/mesh-ip`, WebTransport, hyp vhosts). Nothing from `spoon` or `server` is touched or used. Pages get sockets through `@sockets` instead ("Pages and origins").
- **A native program joining a group a page is already in, and only listening**:
  the kernel sends no new report (the interface is already a member), so the main
  context is not joined for it until it sends there (then it is) or the page leaves.
- **Relaying or forwarding** of any kind, including for browsers or phones.
- **macOS.** Nothing here was run as root on the Mac. The unit tests pass on it
  (Node 25). Unverified there: the tunnel coming up with a `2001:2b:…/128`
  address, the `ff15::/16` route (`tunnel.js` uses `steer()`, a plain interface
  route), whether MLD reports appear on a utun (if not, `join` by asking is the
  way, and the page offers it), whether the kernel answers the membership query,
  `ping6` output parsing, `find.js`.
- **A goodbye in groups, or from a stopping daemon.** A machine that leaves a group,
  or stops, says nothing; the others forget it after the idle time, and until then
  send it group packets it drops (counted as "not for this machine"). A peer's
  programs connected to a daemon that stops, or loses power, wait for a timeout.
- **Unreachable replies for an address nobody has.** A lookup that fails is
  silent; the sender times out. (A closed port of an address that is here refuses.)
- **Fragments**: dropped, so UDP datagrams over 1232 bytes do not get through.
- **MLDv1** reports are not read (Linux sends v2 unless a v1 querier is present).
- **Persistence** of anything but the key: open ports and asked-for groups are gone at restart.
- **A tunnel-less mode, tests against a local DHT testnet, IPv4.** The unit tests
  use a fake swarm; only the loop uses the real DHT.
- **A change to `interface`.** None was needed; that repository is untouched.
  It cannot add an address to an open tunnel, so `tunnel.js` does it with `ip`
  (Linux) or `ifconfig` (macOS, unverified), as it does the group route.
- **A package script.** `overlay/package.json` is untouched; `npm test` there does not run core's tests (see "Running it").
- **Knocks, per-peer openings**: started on request, withdrawn on request, removed.
- **The page** was looked at in a browser (dark scheme, desktop and phone width;
  reach, join, leave, open, close, copy and the refusals in words all exercised
  against container `a`). The light scheme was not looked at.
- From the UX requests: the page still re-renders its lists on every poll (a
  focused button loses focus every 2 s). Not fixed.

## Known and not fixed

- **Anyone on this machine can switch the network off** (or on): any local user or
  process that can reach `127.0.0.1:7300` (web pages cannot: a POST with another
  origin, or from another site, is refused, other ports of localhost included).
  This is F5 again: the API does not know which local user asks, as
  it already lets any of them close ports. Not narrowed (a token readable only by
  the console user would).
- **While off, the DHT forgets this machine only as its records expire**: nothing
  is withdrawn, so others looking it up find a stale record for a while, and fail.

- **A listener that has just gone is believed for up to two seconds**: a new
  connection then reaches the kernel, which refuses it itself. Harmless, but the
  state can list it that long.
- **Under a flood of SYNs to closed ports, most get no refusal**: in the loop, 2000
  SYNs to 2000 closed ports of b in 8 s brought 28 refusals to the sender and 1972
  timeouts, with 16 looks at b's sockets. The bound is the point; a program that
  opens hundreds of connections at once to closed ports waits.
- **Main stays in a group it joined by speaking while a page here is in it**: the
  kernel's answers to the membership query renew it, so main leaves only when the
  page does, not when the program stops.
- **A program bound to `[::]:p` that never joined** still hears every group's
  datagrams on port `p` that this machine lets in (Linux), as before.

- **Several of our addresses in one group** (two web pages, say): a member sends a
  copy to each, and the kernel hands a group's packet to every program in it, so
  core passes on only one (`lib/copies.js`). And two of our own addresses never
  connect to each other: the kernel carries what they say. (macOS puts even
  those packets on the tunnel, so core writes them straight back, unfiltered, as
  Linux would have delivered them.) One packet addressed to
  the group, instead of one per member, would make the first unnecessary.
- **Any web page can make this machine reveal its address (F4).** A page can make
  the browser send a packet to an overlay address of its choosing (an image or a
  fetch to `http://[2001:2b:…]/`); core then looks that address up and connects, and
  the address's owner learns this machine's permanent address. An open design
  question for pages with sockets.
- **The control API does not know which local user is asking (F5).** Anyone with a
  process on this machine can open ports, join groups and ping through it.
- **The key under sudo (F8).** Run with `sudo`, the key lives in a home that the
  user can write, and `key.js` follows symlinks when it reads and chmods it.
- **macOS: the tunnel's write stream has no error listener (F9)**, in the
  `interface` repository, so a write error there would end the process.
- **Anyone who knows an address can watch it (F11):** whether it is online and its
  current IP, from the DHT; and can crowd its DHT record with fakes.

## Found along the way

- **Simultaneous joins miss each other.** A Hyperswarm `join` with server and
  client both set looks while it announces; two machines doing so within a second
  both find nothing, and the next look is ten minutes away. The loop caught this
  when a and b were already connected. Hence "alone in a group: look again".
- **The side that is connected to does not know why.** `peerInfo.topics` is filled
  only on the dialling side. Hence the hello packet.
- **`peerInfo` emits `'topic'`** when a peer already connected is found again under
  a new topic; core uses it so that joining a group while connected works. It is
  marked "remove on next major" in Hyperswarm's source.
- **Banning is unbounded in Hyperswarm**: a banned peer is never collected from
  `swarm.peers`. Core therefore does not ban a peer that announces under somebody
  else's address; it disconnects it, and the lookup's own timeout bounds the retries.
- **Linux hands a socket every group joined on the interface.** Two `find.js` on
  one machine, in different groups but on the same port, heard each other through
  the kernel without core being involved. `find.js` now says its topic in the
  message and ignores others. It also means: a program bound to `[::]:p` hears
  group datagrams to port `p` of any group any program on this machine joined.
- **So the first group rule was a hole.** Core let in any UDP to a joined group;
  with `find.js garden` running on both, a listener on b's `[::]:9999` that joined
  nothing, with no port opened, heard a's datagram to the group's port 9999 (the
  same datagram to b's own address was turned away). Anyone who knew a room word
  reached every UDP port. Now a group datagram gets in only at a port this machine
  itself recently sent to the group on, or an opened one; the loop checks the
  listener hears nothing, then hears it after `open udp 9999`. Still true: the rule
  is per group and port, not per socket, so any socket on a port this machine
  speaks on in the group hears the group.
- **Linux looks multicast routes up in its `local` table first**, where every
  interface has `ff00::/8`. A route for `ff15::/16` in the main table (what
  `steer()` adds) would lose to another interface's; `tunnel.js` adds it to
  `local` with `ip` directly. In the containers `eth0` has no IPv6, so I could
  only reason about the losing case, not observe it. This wants to become an
  option of `steer()` in `interface`.
- **Multicast leaves with hop limit 1** and core delivers it unchanged; fine while
  nothing forwards.
- **A program's group survives `kill -9`** correctly: the kernel sends the leave
  when the socket closes.
- **spoon's `sync.sh` skips every directory named `examples`**; the loop copies
  `core/examples` itself.
- **A bug the tests caught**: a peer evicted to make room stayed in its groups'
  member lists until its connection finished closing, and the next packet to the
  group crashed. Fixed (`_forget`), with a test.
- **A group left may still find you (seen once, not confirmed).** In one loop run
  of three, b's state named a's main address at the end of the pages section,
  while a's main was in no group and the page's checks all passed. Earlier in
  that run a's main had joined and left `garden`, and b also kept a's main in
  `garden` past the idle time. Most likely Hyperswarm's announcement of a's main
  under that group outlived the leave (and a restart), so b, looking up
  `garden`, dialled a's main. One direct attempt to reproduce it (join, leave,
  restart, then b looks) did not, in 30 s. If true, it is older than pages: a
  machine that was in a group can be found by that word for a while after. The
  loop's page check now uses a word a's main never joined. Related, and also
  intermittent: the older check "b: no longer counts a in the group, within the
  idle time" failed in 2 of 5 runs here, and in 1 of 3 on the branch before
  pages: older than this work, not investigated further.
- I wrote `address.js` together with its test rather than test-first; every other
  module had a failing test first.
