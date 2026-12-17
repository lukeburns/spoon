'use strict'
// The core: one address, one tunnel, peers found by address, groups found by topic.
// (contexts.js runs one per context of the machine, on a shared tunnel and filter.)
//
// It is handed a swarm (Hyperswarm) and a tunnel ({ send(packet), on('packet') }) and
// moves IPv6 packets between them. It never passes a peer's packet on to another
// peer, and everything it remembers has a bound and an idle time (limits.js).
const z32 = require('z32')
const a = require('./address')
const pk = require('./packet')
const { Filter } = require('./filter')
const { Seal } = require('./seal')

const MLD_REPORTS = 'ff02::16'
const hex = (b) => Buffer.from(b).toString('hex')
const quiet = (promise) => { if (promise && promise.catch) promise.catch(() => {}) }
const foundOn = (peer, group) => (peer.info.topics || []).some((t) => hex(t) === group.topic)

class Core {
  // `filter` and `cores` are shared by every context of the machine, so that the
  // bounds on peers, lookups, conversations and open ports are for all of them.
  constructor ({ keyPair, swarm, tunnel, limits, now = Date.now, log = () => {}, filter = null, cores = null, copies = null, listeners = null, budget = null }) {
    this.key = keyPair.publicKey
    this.bytes = a.addressFromKey(this.key)
    this.address = a.format(this.bytes)
    this.swarm = swarm
    this.tunnel = tunnel
    this.limits = limits
    this.now = now
    this.log = log
    this.filter = filter || new Filter(limits, now)
    this.cores = cores || [this]
    this.copies = copies // likewise shared: what came to several of our addresses in a group
    this.listeners = listeners // likewise: which programs listen at our addresses (listeners.js)
    this.budget = budget || { at: 0, n: 0 } // likewise: refusals sent this second
    this.refused = 0
    this.peers = new Map() // address -> { address, key, conn, info, found, known, since, heard, in, out }
    this.lookups = new Map() // address -> { discovery, queue, since }
    this.groups = new Map() // address -> { address, bytes, topic, discovery, members, asked, reported, name, greeted }
    this.unsent = {} // reason -> packets from the tunnel that went nowhere
    this.events = []
    this.asked = 0 // when the kernel was last asked which groups are joined
    this._onconnection = this._onconnection.bind(this)
    this._fromTunnel = this._fromTunnel.bind(this)
  }

  start () {
    this.swarm.on('connection', this._onconnection)
    this.tunnel.on('packet', this._fromTunnel)
    // Be found by address: announce under the topic of our own.
    this.announce = this.swarm.join(a.locateTopic(this.bytes), { server: true, client: false })
    this.timer = setInterval(() => this.sweep(), this.limits.SWEEP_MS)
    this.timer.unref()
  }

  stop () {
    clearInterval(this.timer)
    this.swarm.removeListener('connection', this._onconnection)
    this.tunnel.removeListener('packet', this._fromTunnel)
    for (const address of [...this.lookups.keys()]) this._endLookup(address)
    for (const group of [...this.groups.values()]) this._leave(group, 'closing')
    for (const peer of [...this.peers.values()]) this._forget(peer)
    if (this.announce) quiet(this.announce.destroy())
  }

  // ---- peers

  _onconnection (conn, info) {
    conn.on('error', () => {})
    // The only way an address is tied to a connection: it is derived from the key
    // the connection proved it holds.
    const address = a.format(a.addressFromKey(conn.remotePublicKey))
    // Another context of this machine: the kernel carries packets between our own
    // addresses, so a connection would only deliver a group's a second time.
    if (this.cores.some((core) => core.address === address)) {
      if (info.ban) info.ban(true) // not tried again
      return conn.destroy()
    }
    const found = this._howFound(address, info)
    if (!found) {
      // We dialled it, but not under its own address or a group of ours: somebody
      // announcing under an address that is not theirs.
      this.log('turned away ' + address + ': it answered for a topic that is not its own')
      return conn.destroy()
    }
    const old = this.peers.get(address)
    // Full: one we dialled, or are looking for, may put out a peer; a stranger only
    // another stranger. So a burst of new keys cannot push out the peers we have.
    if (!old && this._total('peers') >= this.limits.MAX_PEERS && !this._evict(info.client || this.lookups.has(address))) {
      this.log('too many peers: turned away ' + address)
      return conn.destroy()
    }
    const now = this.now()
    const peer = { core: this, address, key: conn.remotePublicKey, conn, info, found, known: !!(old && old.known), since: now, heard: 0, in: 0, out: 0 }
    this.peers.set(address, peer)
    if (old) old.conn.destroy()
    // One we went looking for is a peer at once. One that came to us is only a
    // connection until something of its is let in or we send it something.
    if (info.client) this._know(peer)

    // Packets go sealed by seal.js, not by the connection's own datagram box.
    peer.seal = new Seal(conn, this.key, {
      held: this.limits.SEAL_HELD,
      onpacket: (buf) => this._fromPeer(peer, buf),
      ondrop: (reason) => this.filter.drop({ src: address }, reason)
    })
    // peerInfo outlives the connection (Hyperswarm keeps one per key): take our
    // listener off when this connection closes, whether or not it was replaced.
    const ontopic = (topic) => { if (this.peers.get(address) === peer) this._onTopic(peer, topic) }
    if (info.on) info.on('topic', ontopic)
    conn.on('close', () => { if (info.off) info.off('topic', ontopic); this._forget(peer) })

    const lookup = this.lookups.get(address)
    if (lookup) {
      for (const pkt of lookup.queue) this._send(peer, pkt)
      this._endLookup(address)
    }
    for (const topic of info.topics || []) this._onTopic(peer, topic)
  }

  _howFound (address, info) {
    if (!info.client) return 'they found us'
    const topics = (info.topics || []).map(hex)
    if (topics.includes(hex(a.locateTopic(a.parse(address))))) return 'we looked up their address'
    for (const group of this.groups.values()) if (topics.includes(group.topic)) return 'group ' + group.address
    return null
  }

  // Strangers (connections nothing of which was let in or sent to) go first, the
  // oldest first; then, if `wanted`, the peer unheard-from longest. -> made room?
  _evict (wanted) {
    const all = this.cores.flatMap((core) => [...core.peers.values()])
    let out = null
    for (const peer of all) if (!peer.known && (!out || peer.since < out.since)) out = peer
    if (!out && wanted) {
      for (const peer of all) {
        if (!out || Math.max(peer.heard, peer.since) < Math.max(out.heard, out.since)) out = peer
      }
    }
    if (!out) return false
    this.log('too many peers: making room')
    out.core._forget(out)
    return true
  }

  _know (peer) {
    if (peer.known) return
    peer.known = true
    this.log('connected to ' + peer.address + ' (' + peer.found + ')')
    this.event('arrived', { address: peer.address })
  }

  // Out of every table now; the connection may take a while to close.
  _forget (peer) {
    peer.conn.destroy()
    if (this.peers.get(peer.address) !== peer) return
    this.peers.delete(peer.address)
    for (const group of this.groups.values()) group.members.delete(peer.address)
    if (!peer.known) return
    this.log('disconnected from ' + peer.address)
    this.event('quiet', { address: peer.address })
  }

  _send (peer, pkt) {
    this._know(peer)
    peer.out++
    quiet(peer.seal.send(pkt))
  }

  // ---- from a peer (design item 5: no relaying; source and destination checked)

  _fromPeer (peer, buf) {
    const p = pk.parse(buf)
    const drop = (reason) => this.filter.drop({ src: peer.address, proto: p && p.proto, dport: p && p.dport }, reason)
    if (!p) return drop('unreadable')
    if (p.src !== peer.address) return drop('wrong source')
    const group = this.groups.get(p.dst)
    if (p.dst !== this.address && !group) return drop('not for this machine')
    if (group && p.proto === 'none') return this._member(group, peer)
    const reason = this.filter.admit(p, !!group, group ? [] : this._groupsOf(peer), this.address)
    if (reason === 'port not open' && !p.rst) return this._closed(peer, p, buf, group)
    if (reason) return drop(reason)
    this._pass(peer, p, buf, group)
  }

  _pass (peer, p, buf, group) {
    if (group) this._member(group, peer)
    this._know(peer)
    if (p.came) this.event('came', { address: peer.address, proto: p.proto, port: p.dport })
    peer.heard = this.now()
    peer.in++
    if (group && this.copies && this.cores.some((core) => core !== this && core.groups.has(p.dst)) && !this.copies.fresh(buf, this.address)) return
    this.tunnel.send(buf)
  }

  // Nothing opened the port: is a program listening at exactly this address (or, in
  // a group, at the group's address or ours) on it? Asked of the system, which may
  // take a moment; the packet waits, a few at a time. If not, the port is closed.
  _closed (peer, p, buf, group) {
    const keys = (group ? [group.address, this.address] : [this.address]).map((x) => x + ' ' + (group ? 'udp' : p.proto) + ' ' + p.dport)
    const since = this.now()
    const decide = (yes) => {
      if (yes) {
        if (!group) this.filter.listened(p)
        return this._pass(peer, p, buf, group)
      }
      this.filter.drop({ src: peer.address, proto: p.proto, dport: p.dport }, 'port not open')
      if (!group) this._refuse(peer, p, buf)
    }
    const l = this.listeners
    const known = l ? l.knows(keys, since) : false
    if (known !== null) return decide(known)
    if (!l.hold(peer.address)) return this.filter.drop({ src: peer.address, proto: p.proto, dport: p.dport }, 'too many waiting')
    l.look(since).then(() => {
      l.unhold(peer.address)
      if (this.peers.get(peer.address) === peer) decide(l.knows(keys, since))
    })
  }

  // A closed port answers, as the kernel would: TCP with a RST, UDP with ICMPv6 port
  // unreachable. Only to the peer that sent it (its key proved the source), never to
  // a RST (the caller) or an ICMP error (not TCP or UDP), and a bounded number a
  // second, for each peer and in all. It makes no conversation and no peer of a
  // stranger, so a stranger gains nothing it could use to stay.
  _refuse (peer, p, buf) {
    if (p.dst !== this.address || (p.proto !== 'tcp' && p.proto !== 'udp')) return
    const now = this.now()
    const second = (b) => { if (now - b.at >= 1000) { b.at = now; b.n = 0 } return b }
    const mine = second(peer.refusals || (peer.refusals = { at: now, n: 0 }))
    const all = second(this.budget)
    if (mine.n >= this.limits.REFUSE_PER_PEER || all.n >= this.limits.REFUSE_PER_SEC) return
    const reply = p.proto === 'tcp' ? pk.reset(buf, p) : pk.unreachable(buf, p)
    if (!reply) return
    mine.n++; all.n++; this.refused++
    quiet(peer.seal.send(reply))
  }

  listenersHeld () { return this.listeners ? this.listeners.heldAll : 0 }

  // ---- from the tunnel

  _fromTunnel (buf) {
    const p = pk.parse(buf)
    if (!p) return
    if (p.dst === MLD_REPORTS) return this._reported(pk.memberships(buf) || [])
    const unsent = (reason) => { this.unsent[reason] = (this.unsent[reason] || 0) + 1 }
    if (p.src !== this.address) return unsent('wrong source')
    if (a.isGroup(p.dstBytes)) {
      let group = this.groups.get(p.dst)
      // A program here speaks from the main address in a group another of our
      // addresses is in (a context joins only when asked): the kernel is in it already, so its join made no report. Its datagram
      // says the same, and is taken as one.
      if (!group && !this.label && p.proto === 'udp' && this.cores.some((c) => c !== this && c.groups.has(p.dst))) {
        try { group = this._join(p.dst); group.reported = this.now() } catch (err) { this.log(err.message) }
      }
      if (!group) return unsent('group not joined')
      this.filter.sent(p, true)
      for (const address of group.members.keys()) this._send(this.peers.get(address), buf)
      return
    }
    if (!a.inPrefix(p.dstBytes) || p.dst === this.address) return unsent('not an overlay address')
    const ours = this.filter.sent(p)
    const peer = this.peers.get(p.dst)
    if (peer) return this._send(peer, buf)
    // Nobody we know: look the address up, and hold a few packets meanwhile.
    let lookup = this.lookups.get(p.dst)
    if (!lookup) {
      // Only for a conversation of ours: the kernel's answers to a peer that has just
      // gone (SYN-ACK, RST, echo reply, ICMP errors) would let a stranger fill the table.
      if (!ours) return unsent('not ours to start')
      if (this._total('lookups') >= this.limits.MAX_LOOKUPS) return unsent('too many lookups')
      const discovery = this.swarm.join(a.locateTopic(p.dstBytes), { server: false, client: true })
      lookup = { discovery, queue: [], since: this.now() }
      this.lookups.set(p.dst, lookup)
      this.log('looking for ' + p.dst)
    }
    if (lookup.queue.length >= this.limits.LOOKUP_QUEUE) return unsent('queue full while looking')
    lookup.queue.push(Buffer.from(buf))
  }

  _endLookup (address) {
    quiet(this.lookups.get(address).discovery.destroy())
    this.lookups.delete(address)
  }

  // ---- groups (design item 7)

  // Join because somebody asked (the page, the CLI). -> the group's address
  join (address, name = null) {
    const group = this._join(address, name)
    group.asked = true
    if (name) group.name = name
    return group.address
  }

  leave (address) {
    const group = this.groups.get(address)
    if (!group) return
    group.asked = false
    if (!group.reported) this._leave(group, 'asked to')
  }

  _join (address, name = null) {
    const bytes = a.parse(address)
    if (!bytes || !a.isGroup(bytes)) throw new Error('not a group address (' + a.GROUP_PREFIX + '): ' + address)
    let group = this.groups.get(a.format(bytes))
    if (group) return group
    if (this.groups.size >= this.limits.MAX_GROUPS) throw new Error('at most ' + this.limits.MAX_GROUPS + ' groups can be joined')
    const topic = a.groupTopic(bytes)
    group = { address: a.format(bytes), bytes, topic: hex(topic), members: new Map(), asked: false, reported: 0, name, greeted: this.now(), look: this.limits.GROUP_LOOK_AGAIN_MS, lookAt: this.now() + this.limits.GROUP_LOOK_AGAIN_MS }
    // Both announce and look: whoever joins second finds whoever joined first.
    group.discovery = this.swarm.join(topic, { server: true, client: true })
    this.groups.set(group.address, group)
    this.log('joined group ' + group.address)
    this.event('entered', this._groupEvent(group))
    for (const peer of this.peers.values()) if (foundOn(peer, group)) this._member(group, peer)
    return group
  }

  _leave (group, why) {
    quiet(group.discovery.destroy())
    this.groups.delete(group.address)
    this.log('left group ' + group.address + ' (' + why + ')')
    this.event('left', this._groupEvent(group))
  }

  _groupEvent (group) {
    return group.name ? { address: group.address, topic: group.name } : { address: group.address }
  }

  // The kernel's MLD reports, seen on the tunnel: which groups programs here are in.
  _reported (records) {
    for (const { group: address, member } of records) {
      if (!address.startsWith('ff15:')) continue
      let group = this.groups.get(address)
      if (member) {
        // A group another context was asked into: the program here is that
        // context's (a page's helper), and the main address must not be drawn in.
        if (!group && this.cores.some((c) => c !== this && c.groups.has(address))) continue
        try { group = group || this._join(address) } catch (err) { this.log(err.message); continue }
        group.reported = this.now()
      } else if (group) {
        group.reported = 0
        if (!group.asked) this._leave(group, 'no program here is in it any more')
      }
    }
  }

  _onTopic (peer, topic) {
    for (const group of this.groups.values()) if (group.topic === hex(topic)) this._member(group, peer)
  }

  _groupsOf (peer) {
    return [...this.groups.values()].filter((g) => g.members.has(peer.address)).map((g) => g.address)
  }

  // This peer is in the group: we found it on the group's topic, or it said so.
  // A member we did not know is told, once, that we are in it too.
  _member (group, peer) {
    const known = group.members.has(peer.address)
    if (!known && group.members.size >= this.limits.MAX_GROUP_MEMBERS) this._makeRoom(group)
    group.members.set(peer.address, this.now())
    peer.heard = this.now()
    if (!known) this._send(peer, pk.hello(this.bytes, group.bytes))
  }

  // Full: put out one known only by its hello before one we found on the topic, the
  // one heard from longest ago first. (Refusing newcomers let whoever filled the
  // list, and kept saying hello, hold it for ever.)
  _makeRoom (group) {
    const all = [...group.members]
    const said = all.filter(([address]) => !foundOn(this.peers.get(address), group))
    const [address] = (said.length ? said : all).reduce((out, m) => (m[1] < out[1] ? m : out))
    group.members.delete(address)
  }

  _total (table) {
    return this.cores.reduce((n, core) => n + core[table].size, 0)
  }

  // ---- time

  sweep () {
    const now = this.now()
    const { LOOKUP_TIMEOUT_MS, PEER_IDLE_MS, GROUP_IDLE_MS } = this.limits
    this.filter.sweep()
    for (const [address, lookup] of this.lookups) {
      if (now - lookup.since < LOOKUP_TIMEOUT_MS) continue
      this._endLookup(address)
      this.log('nobody found at ' + address)
    }
    for (const peer of this.peers.values()) {
      if (now - Math.max(peer.heard, peer.since) > PEER_IDLE_MS) this._forget(peer)
    }
    let reported = false
    for (const group of this.groups.values()) {
      if (group.reported && now - group.reported > GROUP_IDLE_MS) {
        group.reported = 0
        if (!group.asked) { this._leave(group, 'idle'); continue }
      }
      reported = reported || group.reported > 0
      for (const [address, heard] of group.members) if (now - heard > GROUP_IDLE_MS) group.members.delete(address)
      // Two machines joining at the same moment each look before the other has
      // announced, and the swarm looks again only after ten minutes. So look again
      // soon, then less often. And keep looking: between some networks only one side
      // can start a connection, so whoever joins later may depend on us to find them.
      if (now >= group.lookAt) {
        group.look = group.members.size ? this.limits.GROUP_LOOK_COMPANY_MS : Math.min(group.look * 2, this.limits.GROUP_LOOK_ALONE_MS)
        group.lookAt = now + group.look
        quiet(group.discovery.refresh())
      }
      if (now - group.greeted < GROUP_IDLE_MS / 3) continue
      group.greeted = now
      for (const address of group.members.keys()) this._send(this.peers.get(address), pk.hello(this.bytes, group.bytes))
    }
    // Ask the kernel which groups are still joined; its reports renew them.
    if (reported && now - this.asked >= GROUP_IDLE_MS / 3) {
      this.asked = now
      this.tunnel.send(pk.membershipQuery())
    }
  }

  // Ports are opened and closed through here so that the page hears of it.
  open (proto, port) {
    this.filter.open(proto, port, this.address)
    this.event('opened', { proto, port: Number(port) })
  }

  close (proto, port) {
    this.filter.close(proto, port, this.address)
    this.event('closed', { proto, port: Number(port) })
  }

  // kind: arrived | quiet (a peer), came (to an opened port), opened | closed (a
  // port), entered | left (a group).
  event (kind, fields) {
    this.events.unshift({ kind, at: this.now(), ...fields })
    this.events.length = Math.min(this.events.length, this.limits.RECENT_EVENTS)
  }

  // Everything the page shows, as plain data.
  state () {
    const now = this.now()
    const age = (t) => Math.round((now - t) / 1000)
    return {
      address: this.address,
      key: z32.encode(this.key),
      peers: [...this.peers.values()].filter((p) => p.known).map((p) => ({
        address: p.address, key: z32.encode(p.key), found: p.found, connected: age(p.since), heard: p.heard ? age(p.heard) : null, in: p.in, out: p.out
      })),
      looking: [...this.lookups].map(([address, l]) => ({ address, age: age(l.since), queued: l.queue.length })),
      groups: [...this.groups.values()].map((g) => ({
        address: g.address, name: g.name, joinedBy: g.asked ? 'you' : 'a program here', program: g.reported > 0, members: [...g.members.keys()]
      })),
      filter: { ...this.filter.state(this.address), listening: this.listeners ? this.listeners.listening(this.address) : [] },
      refused: this.refused,
      unsent: { ...this.unsent },
      events: this.events.map(({ kind, at, ...fields }) => ({ kind, ageSec: age(at), ...fields }))
    }
  }
}

module.exports = { Core }
