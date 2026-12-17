// A swarm and a tunnel that only remember what was asked of them.
const { EventEmitter } = require('events')
const a = require('../lib/address')
const { Core } = require('../lib/core')
const { defaults } = require('../lib/limits')
const { Seal } = require('../lib/seal')
const { Listeners } = require('../lib/listeners')

const hex = (b) => b.toString('hex')
const keyOf = (n) => Buffer.alloc(32, n)
const addrOf = (n) => a.format(a.addressFromKey(keyOf(n)))

class FakeSwarm extends EventEmitter {
  constructor (key = keyOf(1)) { super(); this.key = key; this.joined = []; this.destroyed = false }
  async destroy () { this.destroyed = true }
  join (topic, opts) {
    const d = { topic: hex(topic), opts, destroyed: false, refreshed: 0, destroy: async () => { d.destroyed = true }, refresh: async () => { d.refreshed++ } }
    this.joined.push(d)
    return d
  }

  live (topic) { return this.joined.filter((d) => d.topic === hex(topic) && !d.destroyed) }

  // A connection with the peer whose key is keyOf(n). `topics`: found by us on these.
  // The far end is that peer, with a real Seal: conn.sent is what it opened,
  // conn.message(pkt) seals a packet from it, conn.emit('message', d) is the raw wire.
  connect (n, topics = null) {
    const [conn, far] = pair(this.key, keyOf(n))
    conn.sent = []
    const seal = new Seal(far, keyOf(n), { onpacket: (p) => conn.sent.push(p) })
    conn.message = (pkt) => seal.send(pkt)
    conn.far = far
    const info = new EventEmitter()
    info.client = !!topics
    info.topics = topics ? [...topics] : []
    info.publicKey = conn.remotePublicKey
    info.banned = false
    info.ban = (val) => { info.banned = val }
    info.find = (topic) => { info.topics.push(topic); info.emit('topic', topic) }
    this.emit('connection', conn, info)
    conn.link.open()
    conn.info = info
    return conn
  }
}

class FakeTunnel extends EventEmitter {
  constructor () { super(); this.got = []; this.addresses = [] }
  send (buf) { this.got.push(Buffer.from(buf)); return true }
  add (address) { this.addresses.push(address) }
  remove (address) { this.addresses = this.addresses.filter((x) => x !== address) }
}

// Two ends of a connection, x (to the peer keyed k2) and y (to k1). What is written
// waits until link.open(); then x's first, as a real one would arrive.
function pair (k1, k2) {
  const link = { opened: false, queued: [[], []], hold: false, held: [] }
  link.open = () => { link.opened = true; for (const go of [...link.queued[0], ...link.queued[1]]) go() }
  const end = (remote) => {
    const c = new EventEmitter()
    c.remotePublicKey = remote
    c.link = link
    c.wire = [] // datagrams that arrived at this end
    c.destroyed = false
    c.slow = false // a real connection closes some time after destroy()
    c.destroy = () => { if (!c.destroyed) { c.destroyed = true; if (!c.slow) c.emit('close') } }
    return c
  }
  const x = end(k2); const y = end(k1)
  const wire = (from, to, i) => {
    from.write = (d) => { const go = () => to.emit('data', Buffer.from(d)); link.opened ? go() : link.queued[i].push(go) }
    from.send = (d) => {
      if (from.destroyed) return
      d = Buffer.from(d)
      to.wire.push(d)
      link.hold ? link.held.push(d) : to.emit('message', d)
    }
  }
  wire(x, y, 0); wire(y, x, 1)
  return [x, y]
}

// `system`: ask a fake system which programs listen. `sys.listening`: what it says listens ('<address> <proto> <port>'); read each
// time it is asked, at once (no pacing), unless `x.slow` holds the read back.
function make (t, over = {}, { system = false } = {}) {
  const clock = { t: 1e6 }
  const swarm = new FakeSwarm()
  const tunnel = new FakeTunnel()
  const limits = { ...defaults, LISTENERS_EVERY_MS: 0, ...over }
  const sys = { listening: new Set(), reads: 0, slow: null }
  const listeners = new Listeners({ limits, now: () => clock.t, read: async () => { sys.reads++; if (sys.slow) await sys.slow; return new Set(sys.listening) } })
  const core = new Core({ keyPair: { publicKey: keyOf(1) }, swarm, tunnel, limits, now: () => clock.t, listeners: system ? listeners : null })
  core.start()
  t.teardown(() => core.stop())
  return { core, swarm, tunnel, clock, sys, me: core.address, out: (pkt) => tunnel.emit('packet', pkt) }
}

module.exports = { make, pair, keyOf, addrOf, hex, FakeSwarm, FakeTunnel }
