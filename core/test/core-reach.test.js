// Design items 3 (reachable by address alone) and 5 (inbound validation).
const test = require('brittle')
const a = require('../lib/address')
const pk = require('../lib/packet')
const { make, keyOf, addrOf } = require('./fakes')
const { udp, tcp, icmp } = require('./helpers')

const locate = (n) => a.locateTopic(a.addressFromKey(keyOf(n)))

test('this machine announces itself under the topic of its own address, as a server only', (t) => {
  const x = make(t)
  t.is(x.me, addrOf(1))
  const mine = x.swarm.live(locate(1))
  t.is(mine.length, 1)
  t.alike(mine[0].opts, { server: true, client: false })
})

test('a packet for an unknown address starts a lookup; the peer with that key gets the queue', (t) => {
  const x = make(t, { LOOKUP_QUEUE: 3 })
  for (let i = 1; i <= 5; i++) x.out(icmp(x.me, addrOf(2), 128, i))
  const looking = x.swarm.live(locate(2))
  t.is(looking.length, 1, 'one lookup however many packets')
  t.alike(looking[0].opts, { server: false, client: true })
  t.is(x.core.state().looking[0].address, addrOf(2))

  const conn = x.swarm.connect(2, [locate(2)])
  t.alike(conn.sent.map((p) => p.readUInt16BE(44)), [1, 2, 3], 'the first three, in order; the rest were not kept')
  t.is(looking[0].destroyed, true, 'the lookup stops once connected')
  t.is(x.core.lookups.size, 0)
  const peer = x.core.state().peers[0]
  t.is(peer.address, addrOf(2)); t.is(peer.found, 'we looked up their address'); t.is(peer.out, 3)

  x.out(icmp(x.me, addrOf(2), 128, 9))
  t.is(conn.sent.length, 4, 'the next packet goes straight to the peer')
  t.is(x.swarm.live(locate(2)).length, 0, 'with no new lookup')
})

test('a peer that answers a lookup under a key that is not that address is never given it', (t) => {
  const x = make(t)
  x.out(icmp(x.me, addrOf(2), 128, 1))
  const impostor = x.swarm.connect(3, [locate(2)])
  t.is(impostor.destroyed, true)
  t.is(impostor.sent.length, 0, 'it is sent nothing')
  t.is(x.core.peers.size, 0)
  t.is(x.core.lookups.size, 1, 'the lookup goes on')
  const real = x.swarm.connect(2, [locate(2)])
  t.is(real.sent.length, 1)
})

test('only what this machine starts may start a lookup, not answers to one who has gone', (t) => {
  const x = make(t)
  x.core.open('tcp', 8080); x.core.open('udp', 4242)
  const b = x.swarm.connect(2)
  b.message(tcp(addrOf(2), x.me, 5000, 8080))
  b.message(udp(addrOf(2), x.me, 6000, 4242))
  b.message(icmp(addrOf(2), x.me, 128, 1))
  b.destroy()
  x.out(tcp(x.me, addrOf(2), 8080, 5000, 0x12)) // SYN-ACK
  x.out(tcp(x.me, addrOf(2), 8080, 5000, 0x14)) // RST-ACK
  x.out(udp(x.me, addrOf(2), 4242, 6000))
  x.out(icmp(x.me, addrOf(2), 129, 1)) // echo reply
  x.out(icmp(x.me, addrOf(2), 1, 0)) // unreachable
  t.is(x.core.lookups.size, 0)
  t.is(x.core.state().unsent['not ours to start'], 5)
  x.out(tcp(x.me, addrOf(2), 5001, 22)) // a connection of our own
  t.is(x.core.lookups.size, 1)
})

test('a conversation this machine started may look its peer up again', (t) => {
  const x = make(t)
  x.out(tcp(x.me, addrOf(3), 5000, 22))
  const c = x.swarm.connect(3, [locate(3)])
  c.destroy()
  x.out(tcp(x.me, addrOf(3), 5000, 22, 0x10))
  t.is(x.core.lookups.size, 1)
})

test('a lookup that finds nobody is given up', (t) => {
  const x = make(t, { LOOKUP_TIMEOUT_MS: 1000 })
  x.out(icmp(x.me, addrOf(2), 128, 1))
  const d = x.swarm.live(locate(2))[0]
  x.clock.t += 999; x.core.sweep()
  t.is(x.core.lookups.size, 1)
  x.clock.t += 2; x.core.sweep()
  t.is(x.core.lookups.size, 0)
  t.is(d.destroyed, true)
})

test('lookups and peers are bounded', (t) => {
  const x = make(t, { MAX_LOOKUPS: 4, MAX_PEERS: 3 })
  for (let n = 10; n < 30; n++) x.out(icmp(x.me, addrOf(n), 128, 1))
  t.is(x.core.lookups.size, 4)
  t.is(x.swarm.joined.filter((d) => !d.destroyed).length, 5, 'our own announcement and four lookups')

  const first = x.swarm.connect(40)
  x.clock.t += 10
  const second = x.swarm.connect(41)
  x.clock.t += 10
  x.swarm.connect(42)
  first.message(icmp(addrOf(40), x.me, 128, 1)) // first is heard from; second never
  x.clock.t += 10
  x.swarm.connect(43)
  t.is(x.core.peers.size, 3)
  t.is(second.destroyed, true, 'the one unheard-from the longest made room')
  t.is(first.destroyed, false)
})

test('when full, strangers make room before peers; a stranger never puts a peer out', (t) => {
  const x = make(t, { MAX_PEERS: 3 })
  const dial = (n) => { x.out(icmp(x.me, addrOf(n), 128, 1)); return x.swarm.connect(n, [locate(n)]) }
  const two = dial(2)
  x.clock.t += 10
  const three = dial(3)
  x.clock.t += 60e3 // both quiet for a minute
  two.message(icmp(addrOf(2), x.me, 128, 1)) // two is heard from; three is not
  const s1 = x.swarm.connect(10) // came to us; nothing of theirs let in
  x.clock.t += 10
  const s2 = x.swarm.connect(11)
  t.is(s1.destroyed, true, 'the older stranger made room')
  t.is(two.destroyed, false); t.is(three.destroyed, false, 'not the peer unheard-from longest')
  s2.message(icmp(addrOf(11), x.me, 128, 1)) // a ping is let in: now a peer
  const s3 = x.swarm.connect(12)
  t.is(s3.destroyed, true, 'all three are peers: the stranger is refused')
  t.is(x.core.peers.has(addrOf(12)), false)
  t.is(two.destroyed || three.destroyed || s2.destroyed, false)
  const four = dial(4)
  t.is(three.destroyed, true, 'one we went looking for puts out the peer unheard-from longest')
  t.is(four.destroyed, false)
  t.is(x.core.peers.size, 3)
})

test('a peer not heard from for long enough is disconnected', (t) => {
  const x = make(t, { PEER_IDLE_MS: 1000 })
  const quiet = x.swarm.connect(2)
  const busy = x.swarm.connect(3)
  x.clock.t += 900
  busy.message(icmp(addrOf(3), x.me, 128, 1))
  x.clock.t += 200; x.core.sweep()
  t.is(quiet.destroyed, true)
  t.is(busy.destroyed, false)
  t.alike(x.core.state().peers.map((p) => p.address), [addrOf(3)])
})

test('packets to and from a peer are sealed by core: no packet crosses as it is, and an unsealed one is dropped', (t) => {
  const x = make(t)
  const conn = x.swarm.connect(2)
  const ping = icmp(x.me, addrOf(2), 128, 7)
  x.out(ping)
  t.is(conn.far.wire.length, 1)
  t.is(pk.parse(conn.far.wire[0]), null, 'what crosses the connection is not the packet')
  t.alike(conn.sent, [ping], 'the peer opens it')
  conn.emit('message', icmp(addrOf(2), x.me, 128, 1)) // as the connection's own box would hand it over
  t.is(x.tunnel.got.length, 0)
  t.is(x.core.state().filter.reasons['not sealed'], 1, 'dropped and counted')
  conn.message(icmp(addrOf(2), x.me, 128, 1))
  t.is(x.tunnel.got.length, 1)
})

test('from the tunnel: only this machine\'s address may be the source, only the overlay the destination', (t) => {
  const x = make(t)
  const conn = x.swarm.connect(2)
  x.out(icmp(addrOf(9), addrOf(2), 128, 1))
  x.out(icmp('fe80::1', addrOf(2), 128, 1))
  t.is(conn.sent.length, 0, 'a packet from another source address is not sent')
  x.out(icmp(x.me, '2001:db8::1', 128, 1))
  x.out(icmp(x.me, x.me, 128, 1))
  t.is(x.core.lookups.size, 0, 'no lookup outside the prefix, or for ourselves')
  t.is(x.core.state().unsent['wrong source'], 2)
})

test('from a peer: the source must be the address of that connection\'s key', (t) => {
  const x = make(t)
  const conn = x.swarm.connect(2)
  conn.message(icmp(addrOf(3), x.me, 128, 1))
  conn.message(icmp(x.me, x.me, 128, 1))
  t.is(x.tunnel.got.length, 0)
  const s = x.core.state().filter
  t.is(s.reasons['wrong source'], 2)
  t.is(s.recent[0].source, addrOf(2), 'the note names the peer it really came from')
  conn.message(icmp(addrOf(2), x.me, 128, 1))
  t.is(x.tunnel.got.length, 1, 'its own address is let through')
  t.is(x.core.state().peers[0].found, 'they found us')
})

test('from a peer: the destination must be this machine; nothing is passed on', (t) => {
  const x = make(t)
  const b = x.swarm.connect(2)
  const c = x.swarm.connect(3)
  b.message(icmp(addrOf(2), addrOf(3), 128, 1))
  b.message(udp(addrOf(2), 'ff15::1234', 5, 5))
  b.message(icmp(addrOf(2), 'ff02::1', 128, 1))
  b.message(Buffer.from('not a packet'))
  t.is(x.tunnel.got.length, 0)
  t.is(c.sent.length, 0, 'not forwarded to the peer it names')
  t.is(x.core.state().filter.reasons['not for this machine'], 3)
  t.is(x.core.state().filter.reasons.unreadable, 1)
})

test('from a peer: the filter decides, and replies to what we sent get back in', (t) => {
  const x = make(t)
  const b = x.swarm.connect(2)
  b.message(tcp(addrOf(2), x.me, 5000, 8080))
  t.is(x.tunnel.got.length, 0)
  t.is(x.core.state().filter.reasons['port not open'], 1)
  x.core.filter.open('tcp', 8080, x.me)
  b.message(tcp(addrOf(2), x.me, 5000, 8080))
  t.is(x.tunnel.got.length, 1)
  x.out(udp(x.me, addrOf(2), 6000, 53))
  b.message(udp(addrOf(2), x.me, 53, 6000))
  t.is(x.tunnel.got.length, 2)
  const p = x.core.state().peers[0]
  t.is(p.in, 2); t.is(p.out, 1)
})

test('a new connection from a peer replaces the old one', (t) => {
  const x = make(t)
  const old = x.swarm.connect(2)
  const fresh = x.swarm.connect(2)
  old.emit('close')
  t.is(x.core.peers.size, 1, 'the old one closing does not remove the peer')
  x.out(icmp(x.me, addrOf(2), 128, 1))
  t.is(fresh.sent.length, 1); t.is(old.sent.length, 0)
  fresh.destroy()
  t.is(x.core.peers.size, 0)
})

test('a connection that closes leaves no listener behind on the peer\'s info', (t) => {
  const x = make(t)
  const old = x.swarm.connect(2)
  const fresh = x.swarm.connect(2) // the old one is replaced, and closes
  t.is(old.info.listenerCount('topic'), 0)
  t.is(fresh.info.listenerCount('topic'), 1)
  fresh.destroy()
  t.is(fresh.info.listenerCount('topic'), 0)
})

test('a peer that connected and was only ever turned away is not listed as a peer', (t) => {
  const x = make(t)
  const b = x.swarm.connect(2)
  b.message(tcp(addrOf(2), x.me, 5000, 22))
  b.message(icmp(addrOf(3), x.me, 128, 1))
  t.alike(x.core.state().peers, [])
  t.is(x.core.state().filter.recent.length, 2, 'what it sent is listed as turned away, with its address')
  t.alike(x.core.state().events, [], 'and nothing is said to have arrived')
  b.message(icmp(addrOf(2), x.me, 128, 1))
  t.is(x.core.state().peers.length, 1, 'listed once something of its is let in')
  const c = x.swarm.connect(3)
  x.out(icmp(x.me, addrOf(3), 128, 1))
  t.is(x.core.state().peers.length, 2, 'or once we send it something')
  c.destroy()
})

test('events have a fixed shape, newest first', (t) => {
  const x = make(t, { RECENT_EVENTS: 8 })
  x.core.open('tcp', 80)
  x.core.open('udp', 53)
  const b = x.swarm.connect(2)
  b.message(tcp(addrOf(2), x.me, 5000, 80))
  b.message(tcp(addrOf(2), x.me, 5000, 80, 0x10))
  b.message(udp(addrOf(2), x.me, 5000, 53))
  x.core.join('ff15::5', 'garden')
  x.core.leave('ff15::5')
  x.core.close('tcp', 80)
  x.clock.t += 4000
  b.destroy()
  t.alike(x.core.state().events, [
    { kind: 'quiet', ageSec: 0, address: addrOf(2) },
    { kind: 'closed', ageSec: 4, proto: 'tcp', port: 80 },
    { kind: 'left', ageSec: 4, address: 'ff15::5', topic: 'garden' },
    { kind: 'entered', ageSec: 4, address: 'ff15::5', topic: 'garden' },
    { kind: 'came', ageSec: 4, address: addrOf(2), proto: 'udp', port: 53 },
    { kind: 'came', ageSec: 4, address: addrOf(2), proto: 'tcp', port: 80 },
    { kind: 'arrived', ageSec: 4, address: addrOf(2) },
    { kind: 'opened', ageSec: 4, proto: 'udp', port: 53 }
  ], 'bounded: the first opening has dropped off the end')
})
