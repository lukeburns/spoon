'use strict'
// What may come in from a peer. Default: nothing new. Replies to conversations this
// machine started, pings and ICMP errors (see limits.js), and new TCP/UDP to ports
// that were opened. To a group: UDP to a port this machine itself sends to that
// group on, or to an opened port. It runs here rather than in the kernel so that it is the same
// on Linux and macOS. One filter serves every address of this machine: an opened
// port and a conversation belong to the local address they were opened or held at,
// and the bounds are for all of them together.
const { ICMP } = require('./packet')

class Filter {
  constructor (limits, now = Date.now) {
    this.limits = limits
    this.now = now
    // Conversations this machine started, and those that came in, kept apart so that
    // what others cause can never push out what this machine started.
    this.flows = new Flows(limits.MAX_FLOWS, limits.FLOWS_PER_ADDRESS)
    this.came = new Flows(limits.MAX_FLOWS, limits.FLOWS_PER_ADDRESS)
    this.ports = new Set() // '<local address> tcp 8080'
    this.passed = 0
    this.dropped = 0
    this.reasons = {}
    this.recent = []
  }

  open (proto, port, at = null) {
    const key = portKey(proto, port, at)
    if (!this.ports.has(key) && this.ports.size >= this.limits.MAX_OPEN_PORTS) {
      throw new Error('at most ' + this.limits.MAX_OPEN_PORTS + ' ports can be open')
    }
    this.ports.add(key)
  }

  close (proto, port, at = null) {
    this.ports.delete(portKey(proto, port, at))
  }

  // A packet this machine is sending: remember the conversation, if it is one this
  // machine started. To a group, the group and port it speaks on (so members may be
  // heard there), and the port it speaks from (so members may answer there), each
  // for the local address that spoke: another context in the group is not opened.
  // -> whether it starts or continues a conversation of ours.
  sent (p, toGroup = false) {
    const { TCP_FLOW_MS, UDP_FLOW_MS, ECHO_FLOW_MS } = this.limits
    if (toGroup) {
      if (p.proto !== 'udp') return false
      this._remember(this.flows, `group ${p.src} ${p.dst} ${p.dport}`, p.dst, UDP_FLOW_MS)
      this._remember(this.flows, `group reply ${p.src} ${p.dst} ${p.sport}`, p.dst, UDP_FLOW_MS)
      return true
    }
    if (p.proto === 'tcp') {
      // Only a SYN starts one: the kernel's answers to a connection that came in are
      // not ours, so closing the port cuts that connection.
      const key = `tcp ${p.src} ${p.dst} ${p.dport} ${p.sport}`
      if (!p.opens && !this._lives(this.flows, key)) return false
      this._remember(this.flows, key, p.dst, TCP_FLOW_MS)
      return true
    }
    if (p.proto === 'udp') {
      // An answer to a datagram that came in renews that visit and is not ours.
      if (this._known(this.came, `came ${p.src} ${p.dst} ${p.dport} ${p.sport}`, p.dst, UDP_FLOW_MS)) return false
      this._remember(this.flows, `udp ${p.src} ${p.dst} ${p.dport} ${p.sport}`, p.dst, UDP_FLOW_MS)
      return true
    }
    if (p.proto === 'icmp' && p.type === ICMP.ECHO_REQUEST) {
      this._remember(this.flows, `echo ${p.src} ${p.dst} ${p.id}`, p.dst, ECHO_FLOW_MS)
      return true
    }
    return false
  }

  // A packet from a peer: null if it may come in, else the reason it may not.
  // `groups`: the joined groups that peer is a member of. `at`: the local address
  // whose opened ports count (for a group, the one that joined it).
  admit (p, toGroup = false, groups = [], at = null) {
    // Switched off, nothing is judged here: an address is just an address, and the
    // machine's own firewall decides. (Core's checks of source and destination stay.)
    const reason = this.limits.FILTER ? this._judge(p, toGroup, groups, at) : null
    if (reason === null) this.passed++
    return reason
  }

  _judge (p, toGroup, groups, at) {
    if (p.proto === 'icmp') {
      if (p.type === ICMP.ECHO_REQUEST) return this.limits.ALLOW_INBOUND_PING ? null : 'ping not allowed'
      if (p.type === ICMP.ECHO_REPLY) return this._known(this.flows, `echo ${p.dst} ${p.src} ${p.id}`, p.src, this.limits.ECHO_FLOW_MS) ? null : 'not a reply to anything sent'
      return p.type < 128 && this.limits.ALLOW_INBOUND_ICMP_ERRORS ? null : 'control message not allowed'
    }
    // Linux hands a group datagram to every socket bound to its port, joined or
    // not: being in the group must not open every port.
    if (toGroup) {
      if (p.proto !== 'udp') return 'not for a group'
      if (this._lives(this.flows, `group ${at} ${p.dst} ${p.dport}`)) return null
      return this.ports.has(portKey('udp', p.dport, at)) ? null : 'port not open'
    }
    if (p.proto !== 'tcp' && p.proto !== 'udp') return 'unreadable'
    const ms = p.proto === 'tcp' ? this.limits.TCP_FLOW_MS : this.limits.UDP_FLOW_MS
    if (this._known(this.flows, `${p.proto} ${p.dst} ${p.src} ${p.sport} ${p.dport}`, p.src, ms)) return null
    if (p.proto === 'udp' && groups.some((g) => this._lives(this.flows, `group reply ${p.dst} ${g} ${p.dport}`))) return null
    // A conversation a listener here let in goes on whether or not it still listens:
    // the kernel has it, and decides.
    if (this._known(this.came, `in ${p.proto} ${p.dst} ${p.src} ${p.sport} ${p.dport}`, p.src, ms)) return null
    if (!this.ports.has(portKey(p.proto, p.dport, at))) return 'port not open'
    // For the page's "someone came": a connection opening, or a first datagram.
    const came = `came ${p.dst} ${p.src} ${p.sport} ${p.dport}`
    p.came = p.proto === 'tcp' ? p.opens : !this._known(this.came, came, p.src, ms)
    if (p.came && p.proto === 'udp') this._remember(this.came, came, p.src, ms)
    return null
  }

  // A packet a program listening at its destination let in (core asked the system):
  // its conversation is remembered, so that the rest of it needs no asking.
  listened (p) {
    const ms = p.proto === 'tcp' ? this.limits.TCP_FLOW_MS : this.limits.UDP_FLOW_MS
    this._remember(this.came, `in ${p.proto} ${p.dst} ${p.src} ${p.sport} ${p.dport}`, p.src, ms)
    const came = `came ${p.dst} ${p.src} ${p.sport} ${p.dport}`
    p.came = p.proto === 'tcp' ? p.opens : !this._known(this.came, came, p.src, ms)
    if (p.came && p.proto === 'udp') this._remember(this.came, came, p.src, ms)
  }

  // Count a packet that was turned away, here or by core, and keep a note of it.
  drop (p, reason) {
    this.dropped++
    this.reasons[reason] = (this.reasons[reason] || 0) + 1
    this.recent.unshift({ source: p.src, proto: p.proto || 'other', port: p.dport || null, reason, at: this.now() })
    this.recent.length = Math.min(this.recent.length, this.limits.RECENT_DROPS)
  }

  sweep () {
    const now = this.now()
    for (const table of [this.flows, this.came]) {
      for (const [key, { until }] of table.all) if (until <= now) table.delete(key)
    }
  }

  state (at = null) {
    const now = this.now()
    return {
      on: !!this.limits.FILTER,
      open: [...this.ports].map((k) => k.split(' ')).filter(([where]) => where === String(at)).map(([, proto, port]) => ({ proto, port: Number(port) })),
      passed: this.passed,
      dropped: this.dropped,
      reasons: { ...this.reasons },
      recent: this.recent.map(({ at, ...r }) => ({ ...r, age: Math.round((now - at) / 1000) }))
    }
  }

  _remember (table, key, address, ms) {
    table.set(key, address, this.now() + ms)
  }

  // Like _known, without renewing: for groups only this machine's sends renew, or
  // members talking among themselves would keep a port open for ever.
  _lives (table, key) {
    const flow = table.all.get(key)
    if (flow === undefined) return false
    if (flow.until <= this.now()) { table.delete(key); return false }
    return true
  }

  _known (table, key, address, ms) {
    if (!this._lives(table, key)) return false
    this._remember(table, key, address, ms)
    return true
  }
}

// Conversations, oldest-used first, bounded in all and for any one remote address:
// a new one from an address at its bound puts out that address's oldest first.
class Flows {
  constructor (max, perAddress) {
    this.max = max
    this.perAddress = perAddress
    this.all = new Map() // key -> { until, address }
    this.by = new Map() // address -> Set of keys, oldest first
  }

  get size () { return this.all.size }

  set (key, address, until) {
    this.delete(key) // so the order stays that of last use
    const mine = this.by.get(address)
    if (mine && mine.size >= this.perAddress) this.delete(mine.values().next().value)
    if (this.all.size >= this.max) this.delete(this.all.keys().next().value)
    this.all.set(key, { until, address })
    if (!this.by.has(address)) this.by.set(address, new Set())
    this.by.get(address).add(key)
  }

  delete (key) {
    const flow = this.all.get(key)
    if (!flow) return
    this.all.delete(key)
    const mine = this.by.get(flow.address)
    mine.delete(key)
    if (mine.size === 0) this.by.delete(flow.address)
  }
}

function portKey (proto, port, at) {
  if (proto !== 'tcp' && proto !== 'udp') throw new Error('protocol must be tcp or udp')
  const n = typeof port === 'number' ? port : /^\d+$/.test(port) ? Number(port) : NaN
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('port must be a number from 1 to 65535')
  return at + ' ' + proto + ' ' + n
}

module.exports = { Filter }
