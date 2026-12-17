'use strict'
// Every number core chose for itself, in one place. All provisional, and constants
// on purpose: only two can be set from outside (see limits() below).
const defaults = {
  MTU: 1280, // the IPv6 minimum; wrapped (24 seal + 24 box + 20 UDX + 48 UDP/IPv6) it is 1396 bytes at most

  MAX_CONTEXTS: 16, // labelled contexts besides the main one (contexts.js); every page with sockets has one

  MAX_PEERS: 64, // connections kept; when full a stranger is put out first, and a peer only for one we wanted
  PEER_IDLE_MS: 5 * 60e3, // a peer not heard from for this long is disconnected

  MAX_LOOKUPS: 16, // addresses being looked for at once
  LOOKUP_TIMEOUT_MS: 15e3, // then give up; the next packet starts again
  LOOKUP_QUEUE: 8, // packets held for an address while it is looked for
  SEAL_HELD: 24, // packets held for a peer until the seal's keys are agreed: a lookup's queue and a hello per group

  MAX_GROUPS: 16, // groups joined at once
  MAX_GROUP_MEMBERS: 32, // peers counted in one group
  GROUP_IDLE_MS: 90e3, // a group no local program reports any more is left; a member not heard from is forgotten

  COPIES_MS: 1500, // copies of one packet, sent to several of our addresses in a group, arrive within this
  MAX_COPIES: 256, // such packets remembered

  GROUP_LOOK_AGAIN_MS: 4e3, // alone in a group: look again after this, then after twice as long, and so on,
  GROUP_LOOK_ALONE_MS: 30e3, // but at least this often,
  GROUP_LOOK_COMPANY_MS: 60e3, // and this often with someone there

  FILTER: 1, // 0: let everything addressed to this machine in (SPOON_CORE_FILTER=off)
  MAX_FLOWS: 4096, // conversations this machine started, remembered so replies get in; as many that came in
  FLOWS_PER_ADDRESS: 256, // of either kind, for any one remote address
  TCP_FLOW_MS: 2 * 60 * 60e3,
  UDP_FLOW_MS: 2 * 60e3,
  ECHO_FLOW_MS: 30e3,
  MAX_OPEN_PORTS: 64,

  LISTENERS_EVERY_MS: 200, // the system is asked which programs listen at most this often
  LISTENERS_FRESH_MS: 2000, // a listener seen is believed this long (a closed port is never believed from an older look)
  LISTENERS_HELD: 32, // packets held while the system is asked, in all
  LISTENERS_HELD_PER_PEER: 4, // and from any one peer
  REFUSE_PER_PEER: 10, // refusals (RST, port unreachable) to one peer, per second
  REFUSE_PER_SEC: 100, // and in all
  CONTEXT_LINGER_MS: 2000, // a context nobody holds stays this long, so its programs' goodbyes get out

  ALLOW_INBOUND_PING: 1, // anyone may ping this machine: it is how a person sees it works
  ALLOW_INBOUND_ICMP_ERRORS: 1, // "unreachable", "too big", ...: without them connections stall

  RECENT_DROPS: 20, // turned-away packets remembered for the page
  RECENT_EVENTS: 50,
  SWEEP_MS: 2e3, // how often idle things are looked for
  PING_TIMEOUT_MS: 20e3 // the page's "reach someone": long enough for a first lookup
}

// SPOON_CORE_FILTER=off      no inbound filter at all, to compare the two designs
// SPOON_CORE_GROUP_IDLE_MS   so that dev/loop.sh need not wait a minute and a half
function limits (env = process.env) {
  const out = { ...defaults }
  if (env.SPOON_CORE_FILTER === 'off') out.FILTER = 0
  const idle = Number(env.SPOON_CORE_GROUP_IDLE_MS)
  if (idle > 0) out.GROUP_IDLE_MS = idle
  return out
}

module.exports = { defaults, limits }
