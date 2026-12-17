'use strict'
// Several ORCHID contexts on the one tunnel. The machine's own key is the main
// context; any other is named by a label and its key derived from the main secret
// seed (key.js). Each is a Core of its own, with its own key, address, swarm, peers
// and lookups, so a peer who meets one never sees another's key. They share the
// tunnel, one filter (ports and conversations are kept per local address) and the
// bounds. A packet from the tunnel goes to the context whose address is its source;
// anything else to the main one. Each context joins groups as itself.
//
// What is opened, joined or made is held by someone: 'api' (the CLI, the page:
// held until undone, however often asked) or a session (a page's helper, through
// a held-open request: counted, and let go when the session ends). A port, a
// group or a context goes when nobody holds it any more.
const { EventEmitter } = require('events')
const { createHash } = require('crypto')
const z32 = require('z32')
const a = require('./address')
const pk = require('./packet')
const { Core } = require('./core')
const { Filter } = require('./filter')
const { Copies } = require('./copies')
const { Listeners } = require('./listeners')
const { HERE } = require('./here')
const { deriveKeyPair, checkLabel } = require('./key')

const about = (core) => ({ label: core.label, ...(core.origin && { origin: core.origin }), address: core.address, key: z32.encode(core.key) })

// The web origin a label stands for: "web:" and the origin; or "web:#" and its sha256,
// the origin told, and believed if it fits; or "web:~" and a hash of it and a secret
// (sockets' labelFor): told, and believed.
const MAX_ORIGIN = 300
function originOf (label, told) {
  if (!label.startsWith('web:')) return null
  if (!/^web:[#~]/.test(label)) return label.slice(4)
  if (typeof told !== 'string' || told.length > MAX_ORIGIN) return null
  if (label.startsWith('web:~')) return told
  return label.slice(5) === createHash('sha256').update(told).digest('base64url') ? told : null
}
const API = 'api'

class Contexts {
  // swarm: the main context's. makeSwarm(keyPair): a swarm for a label (in
  // bin/spoon-core.js, one sharing the main swarm's DHT node).
  // readListeners: how the system is asked which programs listen (listeners.js);
  // none, and only opened ports are open.
  constructor ({ keyPair, swarm, makeSwarm, tunnel, limits, now = Date.now, log = () => {}, readListeners = null }) {
    this.seed = keyPair.seed
    this.makeSwarm = makeSwarm
    this.tunnel = tunnel
    this.limits = limits
    this.now = now
    this.log = log
    this.filter = new Filter(limits, now)
    this.copies = new Copies(limits, now)
    this.listeners = readListeners ? new Listeners({ limits, now, read: readListeners, log }) : null
    this.budget = { at: 0, n: 0 } // refusals this second, for the machine
    this.leaving = new Map() // label -> { core, timer }: nobody holds it; it goes soon
    this.cores = [] // every context's Core; each sees this list, for the bounds
    this.labels = new Map() // label -> Core
    this.holds = new Map() // 'port <address> <proto> <port>' | 'group <address> <group>' | 'context <label>' -> Map(holder -> count)
    this.sessions = new Set()
    this.main = this._core(keyPair, swarm, null)
    this._fromTunnel = this._fromTunnel.bind(this)
  }

  start () {
    this.tunnel.on('packet', this._fromTunnel)
    this.main.start()
  }

  stop () {
    this.tunnel.removeListener('packet', this._fromTunnel)
    this.sessions.clear()
    for (const label of [...this.leaving.keys()]) this._gone(label)
    for (const core of [...this.labels.values()]) this._drop(core)
    this.main.stop()
  }

  _core (keyPair, swarm, label) {
    const port = new EventEmitter() // the Core's view of the tunnel: only its own packets
    port.send = (buf) => this.tunnel.send(buf)
    const log = label ? (text) => this.log(label + ': ' + text) : this.log
    const core = new Core({ keyPair, swarm, tunnel: port, limits: this.limits, now: this.now, log, filter: this.filter, cores: this.cores, copies: this.copies, listeners: this.listeners, budget: this.budget })
    core.label = label
    this.cores.push(core)
    return core
  }

  _fromTunnel (buf) {
    const at = (i) => {
      if (buf.length < 40) return null
      const address = a.format(buf.subarray(i, i + 16))
      return address === HERE ? HERE : this.cores.find((c) => c.address === address)
    }
    const from = at(8)
    // Between our own addresses: macOS routes even these into the tunnel, and they
    // arrive only if written back, with the checksum it left undone. (Linux delivers
    // them itself.)
    if (from && at(24)) return this.tunnel.send(pk.finish(buf))
    if (from === HERE) return // it is this machine's alone
    ;(from || this.main).tunnel.emit('packet', buf)
  }

  // ---- holders

  begin (session) { this.sessions.add(session) }

  // Everything the session held is let go: ports and groups first, then contexts.
  end (session) {
    if (!this.sessions.delete(session)) return
    const keys = [...this.holds].filter(([, by]) => by.has(session)).map(([key]) => key)
    for (const key of keys.sort((x, y) => x.startsWith('context') - y.startsWith('context'))) {
      if (this._unhold(key, session, true)) this._undo(key)
    }
  }

  _checkHolder (holder) {
    if (holder !== API && !this.sessions.has(holder)) throw new Error('no such session')
  }

  // -> whether this is the first holder of key
  _hold (key, holder) {
    let by = this.holds.get(key)
    const first = !by
    if (!by) this.holds.set(key, (by = new Map()))
    by.set(holder, holder === API ? 1 : (by.get(holder) || 0) + 1)
    return first
  }

  // -> whether nobody holds key any more (false if this holder did not hold it)
  _unhold (key, holder, all = false) {
    const by = this.holds.get(key)
    if (!by || !by.has(holder)) return false
    const n = all ? 0 : by.get(holder) - 1
    if (n > 0) by.set(holder, n)
    else by.delete(holder)
    if (by.size) return false
    this.holds.delete(key)
    return true
  }

  _undo (key) {
    const [kind, x, y, z] = key.split(' ')
    if (kind === 'port') this._at(x).close(y, z)
    else if (kind === 'group') this._at(x).leave(y)
    else if (kind === 'context') this.remove(key.slice('context '.length))
  }

  // -> { label, address, key }, the same every time for the same label; and the web
  // origin it is for, if it is for one.
  add (label, holder = API, origin) {
    checkLabel(label)
    this._checkHolder(holder)
    let core = this.labels.get(label)
    const leaving = this.leaving.get(label)
    if (!core && leaving) { // asked again before it went: it stays
      clearTimeout(leaving.timer)
      this.leaving.delete(label)
      this.labels.set(label, (core = leaving.core))
    }
    if (!core) {
      // Full: one that is only lingering goes now, the oldest first.
      if (this.labels.size + this.leaving.size >= this.limits.MAX_CONTEXTS && this.leaving.size) this._gone(this.leaving.keys().next().value)
      if (this.labels.size >= this.limits.MAX_CONTEXTS) throw Object.assign(new Error('at most ' + this.limits.MAX_CONTEXTS + ' contexts besides the main one'), { code: 'FULL' })
      const keyPair = deriveKeyPair(this.seed, label)
      this.tunnel.add(a.format(a.addressFromKey(keyPair.publicKey)))
      core = this._core(keyPair, this.makeSwarm(keyPair), label)
      this.labels.set(label, core)
      core.start()
      this.log('context ' + label + ': ' + core.address)
    }
    core.origin ??= originOf(label, origin)
    this._hold('context ' + label, holder)
    return about(core)
  }

  // A holder lets go of a context; it goes when nobody holds it.
  release (label, holder = API) {
    this._checkHolder(holder)
    if (this._unhold('context ' + checkLabel(label), holder, true)) this.remove(label)
  }

  // Gone, whoever held it, with everything held on it. Its address and connections
  // stay a moment (CONTEXT_LINGER_MS), unlisted: when a page's helper is killed, the
  // kernel's FIN or RST for each of its connections leaves the tunnel from that
  // address just as the session ends, and would otherwise find nobody to carry it.
  remove (label) {
    const core = this.labels.get(checkLabel(label))
    if (!core) return
    this.labels.delete(label)
    for (const key of [...this.holds.keys()]) {
      if (key === 'context ' + label || key.split(' ')[1] === core.address) this.holds.delete(key)
    }
    for (const { proto, port } of this.filter.state(core.address).open) this.filter.close(proto, port, core.address)
    const timer = setTimeout(() => this._gone(label), this.limits.CONTEXT_LINGER_MS)
    timer.unref?.()
    this.leaving.set(label, { core, timer })
  }

  _gone (label) {
    const leaving = this.leaving.get(label)
    if (!leaving) return
    clearTimeout(leaving.timer)
    this.leaving.delete(label)
    this._drop(leaving.core)
  }

  _drop (core) {
    this.cores.splice(this.cores.indexOf(core), 1)
    for (const { proto, port } of this.filter.state(core.address).open) this.filter.close(proto, port, core.address)
    core.stop()
    core.swarm.destroy().catch(() => {})
    try { this.tunnel.remove(core.address) } catch (err) { this.log('tunnel: ' + err.message) }
  }

  // Ports are opened at an address of this machine, the main one if none is given.
  _at (address) {
    const bytes = address == null ? null : a.parse(String(address))
    const core = bytes ? this.cores.find((c) => c.address === a.format(bytes)) : address == null ? this.main : null
    if (!core) throw new Error('not an address of this machine: ' + address)
    return core
  }

  // A port is opened on its first holder and closed when its last lets go.
  open (proto, port, address, holder = API) {
    this._checkHolder(holder)
    const core = this._at(address)
    const key = ['port', core.address, proto, Number(port)].join(' ')
    if (!this.holds.has(key)) core.open(proto, port)
    this._hold(key, holder)
  }

  close (proto, port, address, holder = API) {
    this._checkHolder(holder)
    const core = this._at(address)
    if (this._unhold(['port', core.address, proto, Number(port)].join(' '), holder)) core.close(proto, port)
  }

  // `at`: the address of this machine that joins (the main one if none).
  join (group, name, at, holder = API) {
    this._checkHolder(holder)
    const core = this._at(at)
    const address = core.join(group, name)
    this._hold('group ' + core.address + ' ' + address, holder)
    return address
  }

  leave (group, at, holder = API) {
    this._checkHolder(holder)
    const core = this._at(at)
    const bytes = a.parse(String(group))
    const address = bytes ? a.format(bytes) : group
    if (this._unhold('group ' + core.address + ' ' + address, holder)) core.leave(address)
  }

  state () {
    const contexts = [...this.labels.values()].map((core) => {
      const s = core.state()
      return { ...about(core), peers: s.peers, looking: s.looking, open: s.filter.open, listening: s.filter.listening, groups: s.groups, refused: s.refused }
    })
    return { ...this.main.state(), contexts, listeners: this.listeners ? this.listeners.state() : null }
  }

  // Before the state is read: look at the system again, so that what it says listens
  // is no older than the question. (Bounded like every other look.)
  fresh () {
    return this.listeners ? this.listeners.look(this.now()) : Promise.resolve()
  }
}

module.exports = { Contexts }
