// Ordinary sockets: a program listening at exactly this address is reachable there
// with no call to core; a closed port refuses, to the one who asked, at a bounded rate.
const test = require('brittle')
const pk = require('../lib/packet')
const { make, addrOf } = require('./fakes')
const { tcp, udp, icmp } = require('./helpers')

const tick = () => new Promise((resolve) => setImmediate(resolve))
const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 10)); for (let i = 0; i < 5; i++) await tick() }
const B = addrOf(2)

test('listening at exactly this address opens the port; asked of the system only for what nothing else admits', async (t) => {
  const x = make(t, {}, { system: true })
  const b = x.swarm.connect(2)
  x.sys.listening.add(x.me + ' tcp 80')
  b.message(tcp(B, x.me, 5000, 80))
  await settle()
  t.is(x.tunnel.got.length, 1, 'the SYN reached the kernel')
  t.is(x.sys.reads, 1)
  b.message(tcp(B, x.me, 5000, 80, 0x10))
  t.is(x.tunnel.got.length, 2, 'the rest of the connection needs no asking')
  t.is(x.sys.reads, 1)
  x.out(tcp(x.me, B, 80, 5000, 0x12))
  t.is(b.sent.length, 1, 'and the kernel answers')
  b.message(icmp(B, x.me, 128, 7))
  t.is(x.sys.reads, 1, 'a ping does not ask')
  t.is(x.core.state().events[0].kind, 'came')
})

test('the wildcard, another address of this machine, or another protocol do not open it', async (t) => {
  const x = make(t, {}, { system: true })
  const b = x.swarm.connect(2)
  x.sys.listening.add(':: tcp 80').add('2001:2b::99 tcp 81').add(x.me + ' udp 82')
  for (const port of [80, 81, 82]) b.message(tcp(B, x.me, 5000, port))
  await settle()
  t.is(x.tunnel.got.length, 0)
  t.is(x.core.state().filter.reasons['port not open'], 3)
})

test('the listener gone: connections under way go on, a new one is refused', async (t) => {
  const x = make(t, { LISTENERS_FRESH_MS: 1000 }, { system: true })
  const b = x.swarm.connect(2)
  x.sys.listening.add(x.me + ' tcp 80')
  b.message(tcp(B, x.me, 5000, 80))
  await settle()
  x.sys.listening.clear()
  x.clock.t += 2000
  b.message(tcp(B, x.me, 5000, 80, 0x10))
  t.is(x.tunnel.got.length, 2, 'the kernel decides for the connection it has')
  b.message(tcp(B, x.me, 5001, 80))
  await settle()
  t.is(x.tunnel.got.length, 2)
  const rst = b.sent.find((p) => pk.parse(p).proto === 'tcp')
  t.ok(rst && pk.parse(rst).rst, 'refused')
})

test('the short gap after a listener appears: a packet waits for a look begun after it came, then gets in', async (t) => {
  const x = make(t, {}, { system: true })
  const b = x.swarm.connect(2)
  b.message(udp(B, x.me, 6000, 4242))
  await settle()
  t.is(x.tunnel.got.length, 0)
  t.is(b.sent.length, 1, 'nobody listening yet: refused')
  x.sys.listening.add(x.me + ' udp 4242')
  x.clock.t += 1
  let go
  x.sys.slow = new Promise((resolve) => { go = resolve })
  b.message(udp(B, x.me, 6001, 4242))
  await settle()
  t.is(x.tunnel.got.length, 0, 'held while the system is asked')
  t.is(b.sent.length, 1, 'and not refused meanwhile')
  go(); x.sys.slow = null
  await settle()
  t.is(x.tunnel.got.length, 1, 'then let in')
})

test('a closed TCP port answers RST, a closed UDP port ICMPv6 port unreachable, to that peer only', async (t) => {
  const x = make(t, {}, { system: true })
  const b = x.swarm.connect(2)
  const c = x.swarm.connect(3)
  b.message(tcp(B, x.me, 5000, 80))
  b.message(udp(B, x.me, 6000, 53))
  await settle()
  t.is(b.sent.length, 2)
  const [r, u] = b.sent.map((p) => pk.parse(p))
  t.is(r.proto, 'tcp'); t.ok(r.rst); t.is(r.src, x.me); t.is(r.dport, 5000)
  t.is(u.proto, 'icmp'); t.is(u.type, 1)
  t.is(c.sent.length, 0)
  t.absent(x.core.state().peers.some((p) => p.address === B), 'a refusal does not make a stranger a peer')
  t.is(x.core.state().refused, 2)
})

test('never in answer to a RST or an ICMP error, never to a group, never for an address not ours', async (t) => {
  const x = make(t, {}, { system: true })
  const b = x.swarm.connect(2)
  b.message(tcp(B, x.me, 5000, 80, 0x04))
  b.message(tcp(B, x.me, 5000, 80, 0x14))
  b.message(icmp(B, x.me, 1, 0))
  b.message(udp(B, 'ff15::1234', 6000, 53))
  b.message(tcp(B, addrOf(3), 5000, 80))
  await settle()
  t.is(b.sent.length, 0)
})

test('refusals are bounded per peer and in all, and leave no state behind', async (t) => {
  const x = make(t, { REFUSE_PER_PEER: 3, REFUSE_PER_SEC: 5 }, { system: true })
  const peers = [2, 3, 4].map((n) => x.swarm.connect(n))
  for (const [i, p] of peers.entries()) for (let port = 1; port <= 10; port++) p.message(tcp(addrOf(i + 2), x.me, 5000, port))
  await settle()
  t.alike(peers.map((p) => p.sent.length), [3, 2, 0], 'three to the first, then the machine is out for this second')
  t.is(x.core.filter.came.size + x.core.filter.flows.size, 0, 'no conversations remembered')
  x.clock.t += 1000
  peers[2].message(tcp(addrOf(4), x.me, 5000, 99))
  await settle()
  t.is(peers[2].sent.length, 1, 'a second later, again')
})

test('a flood of packets to closed ports asks the system a bounded number of times', async (t) => {
  const x = make(t, { LISTENERS_EVERY_MS: 50 }, { system: true })
  const b = x.swarm.connect(2)
  const t0 = Date.now()
  for (let port = 1; port <= 2000; port++) b.message(tcp(B, x.me, 5000, port))
  await new Promise((resolve) => setTimeout(resolve, 120))
  t.ok(x.sys.reads <= Math.ceil((Date.now() - t0) / 50) + 1, x.sys.reads + ' reads')
  t.ok(x.core.listenersHeld() <= x.core.limits.LISTENERS_HELD, 'packets held are bounded')
})

test('group: a program bound to the group address, or to this address, on that port, hears it', async (t) => {
  const x = make(t, {}, { system: true })
  const G = 'ff15::1234'
  x.core.join(G)
  const b = x.swarm.connect(2, [require('../lib/address').groupTopic(require('../lib/address').parse(G))])
  const before = x.tunnel.got.length
  b.message(udp(B, G, 6000, 4242))
  await settle()
  t.is(x.tunnel.got.length, before, 'nobody listening: not heard')
  x.sys.listening.add(G + ' udp 4242')
  x.clock.t += 1
  b.message(udp(B, G, 6000, 4242))
  await settle()
  t.is(x.tunnel.got.length, before + 1, 'bound to the group')
  x.sys.listening.clear(); x.sys.listening.add(x.me + ' udp 4243')
  x.clock.t += 5000
  b.message(udp(B, G, 6000, 4243))
  await settle()
  t.is(x.tunnel.got.length, before + 2, 'bound to this address')
  t.absent(b.sent.some((p) => pk.parse(p).proto === 'icmp'), 'a group is never answered')
})
