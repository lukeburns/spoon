// Design item 7: groups as rendezvous.
const test = require('brittle')
const a = require('../lib/address')
const pk = require('../lib/packet')
const { make, addrOf } = require('./fakes')
const { udp, tcp, icmp } = require('./helpers')

const G = a.groupAddress('garden')
const g = a.format(G)
const topic = a.groupTopic(G)
// captured on Linux 6.8: the kernel's reports for ff15:1111:2222:3333:4444:5555:6666:7777
const K = 'ff15:1111:2222:3333:4444:5555:6666:7777'
const kTopic = a.groupTopic(a.parse(K))
const report = (type) => Buffer.from('6000000000240001fe8000000000000093bc594f01808158ff0200000000000000000000000000163a000502000001008f00223600000001' + type + '000000ff151111222233334444555566667777', 'hex')
const JOIN = report('04'); const STILL = report('02'); const LEAVE = report('03')
const isHello = (buf, group = g) => { const p = pk.parse(buf); return p.proto === 'none' && p.dst === group }

test('a program joining a group on the tunnel is noticed, and so is its leaving', (t) => {
  const x = make(t)
  x.out(JOIN); x.out(JOIN) // the kernel says it twice
  const d = x.swarm.live(kTopic)
  t.is(d.length, 1)
  t.alike(d[0].opts, { server: true, client: true })
  t.alike(x.core.state().groups.map((s) => [s.address, s.joinedBy]), [[K, 'a program here']])
  x.out(LEAVE)
  t.is(d[0].destroyed, true)
  t.is(x.core.groups.size, 0)
})

test('only ff15 groups are joined, however the kernel reports others', (t) => {
  const x = make(t)
  x.out(Buffer.from(JOIN.toString('hex').replace('ff151111', 'ff021111'), 'hex'))
  t.is(x.core.groups.size, 0)
  t.exception(() => x.core.join('ff02::1'), /group address/)
  t.exception(() => x.core.join(addrOf(2)), /group address/)
})

test('a group nobody here reports any more is left after the idle time; while reported it is asked about', (t) => {
  const x = make(t, { GROUP_IDLE_MS: 9000 })
  x.out(JOIN)
  x.clock.t += 3001; x.core.sweep()
  const q = x.tunnel.got.map((b) => pk.parse(b)).filter((p) => p.type === pk.ICMP.MLD_QUERY)
  t.is(q.length, 1, 'the kernel is asked what is joined')
  x.clock.t += 3000; x.out(STILL)
  x.clock.t += 8000; x.core.sweep()
  t.is(x.core.groups.size, 1, 'reported again in time: kept')
  x.clock.t += 1001; x.core.sweep()
  t.is(x.core.groups.size, 0)
  t.is(x.swarm.live(kTopic).length, 0)
})

test('a group joined by asking stays until asked to leave, even if a program comes and goes', (t) => {
  const x = make(t, { GROUP_IDLE_MS: 1000 })
  t.is(x.core.join(K, 'garden'), K)
  x.out(JOIN); x.out(LEAVE)
  x.clock.t += 5000; x.core.sweep()
  t.is(x.core.groups.size, 1)
  t.is(x.swarm.live(kTopic).length, 1, 'one rendezvous, not two')
  t.alike(x.core.state().groups.map((s) => [s.name, s.joinedBy]), [['garden', 'you']])
  x.core.leave(K)
  t.is(x.core.groups.size, 0)
  t.is(x.swarm.live(kTopic).length, 0)
})

test('a peer found on the group\'s topic is told we are in it, and gets what is sent to the group', (t) => {
  const x = make(t)
  x.core.join(g)
  const member = x.swarm.connect(2, [topic])
  const other = x.swarm.connect(3)
  t.is(member.sent.length, 1); t.ok(isHello(member.sent[0]))
  t.is(x.core.state().peers.find((p) => p.address === addrOf(2)).found, 'group ' + g)
  x.out(udp(x.me, g, 4242, 4242))
  t.is(member.sent.length, 2)
  t.is(other.sent.length, 0, 'a peer not in the group gets nothing')
  t.alike(x.core.state().groups[0].members, [addrOf(2)])
})

test('a packet to a group this machine has not joined goes nowhere', (t) => {
  const x = make(t)
  const peer = x.swarm.connect(2, [topic])
  x.out(udp(x.me, g, 4242, 4242))
  t.is(peer.destroyed, true, 'found on a topic we are not on: not kept')
  t.is(x.core.state().unsent['group not joined'], 1)
  t.is(x.core.lookups.size, 0)
})

test('a peer that connected to us is in the group once it says so, and is answered once', (t) => {
  const x = make(t)
  x.core.join(g)
  const peer = x.swarm.connect(2)
  x.out(udp(x.me, g, 4242, 4242))
  t.is(peer.sent.length, 0, 'not a member yet')
  peer.message(pk.hello(a.parse(addrOf(2)), G))
  t.is(peer.sent.length, 1); t.ok(isHello(peer.sent[0]), 'told that we are in it too')
  peer.message(pk.hello(a.parse(addrOf(2)), G))
  t.is(peer.sent.length, 1, 'not answered again')
  t.is(x.tunnel.got.length, 0, 'a hello is never handed to the tunnel')
  x.out(udp(x.me, g, 4242, 4242))
  t.is(peer.sent.length, 2)
})

test('a peer already connected becomes a member when it turns up on the group\'s topic', (t) => {
  const x = make(t)
  const peer = x.swarm.connect(2)
  x.core.join(g)
  peer.info.find(topic)
  t.ok(isHello(peer.sent[0]))
  t.alike(x.core.state().groups[0].members, [addrOf(2)])
  const early = x.swarm.connect(3, [a.groupTopic(a.groupAddress('orchard'))])
  t.is(early.destroyed, true)
})

test('from a peer to a group: delivered if we are in it and the source is honest', (t) => {
  const x = make(t)
  const peer = x.swarm.connect(2)
  peer.message(udp(addrOf(2), g, 4242, 4242))
  t.is(x.tunnel.got.length, 0, 'not joined: dropped')
  x.core.join(g)
  peer.message(udp(addrOf(3), g, 4242, 4242))
  t.is(x.tunnel.got.length, 0, 'wrong source: dropped')
  peer.message(tcp(addrOf(2), g, 1, 2))
  t.is(x.tunnel.got.length, 0, 'TCP to a group: dropped')
  x.out(udp(x.me, g, 4242, 4242)) // this machine speaks in the group on 4242
  peer.message(udp(addrOf(2), g, 4242, 4242))
  t.is(x.tunnel.got.length, 1)
  t.alike(x.core.state().groups[0].members, [addrOf(2)], 'and whoever speaks in the group is in it')
  t.ok(isHello(peer.sent[0]))
})

test('knowing a group is not a way in: only ports this machine speaks on in the group, or opened ones', (t) => {
  // Linux hands a group datagram to every socket bound to its port, joined or not.
  const x = make(t)
  x.core.join(g)
  const peer = x.swarm.connect(2, [topic])
  x.out(udp(x.me, g, 47474, 47474)) // find.js here, saying hello on 47474
  peer.message(udp(addrOf(2), g, 47474, 47474))
  t.is(x.tunnel.got.length, 1, 'the other finder is heard')
  peer.message(udp(addrOf(2), g, 50000, 9999))
  t.is(x.tunnel.got.length, 1, 'a listener on 9999 that joined nothing is not reached through the group')
  t.is(x.core.state().filter.recent[0].port, 9999)
  t.is(x.core.state().filter.recent[0].reason, 'port not open')
  x.core.open('udp', 9999)
  peer.message(udp(addrOf(2), g, 50000, 9999))
  t.is(x.tunnel.got.length, 2, 'unless 9999 is opened')
})

test('a member may answer what this machine sent to the group, at the port it was sent from', (t) => {
  const x = make(t)
  x.core.join(g)
  const member = x.swarm.connect(2, [topic])
  const stranger = x.swarm.connect(3)
  x.out(udp(x.me, g, 6000, 4242))
  stranger.message(udp(addrOf(3), x.me, 4242, 6000))
  t.is(x.tunnel.got.length, 0, 'not from one who is not in the group')
  member.message(udp(addrOf(2), x.me, 4242, 6001))
  t.is(x.tunnel.got.length, 0, 'not to another port')
  member.message(udp(addrOf(2), x.me, 4242, 6000))
  t.is(x.tunnel.got.length, 1)
})

test('members are greeted again from time to time; one not heard from is forgotten', (t) => {
  const x = make(t, { GROUP_IDLE_MS: 9000, PEER_IDLE_MS: 1e9 })
  x.core.join(g)
  const stays = x.swarm.connect(2, [topic])
  const goes = x.swarm.connect(3, [topic])
  x.clock.t += 3001; x.core.sweep()
  t.is(stays.sent.filter((b) => isHello(b)).length, 2)
  x.clock.t += 5000
  stays.message(pk.hello(a.parse(addrOf(2)), G))
  x.clock.t += 4500; x.core.sweep()
  t.alike(x.core.state().groups[0].members, [addrOf(2)])
  t.is(goes.destroyed, false, 'only forgotten as a member; the connection has its own idle time')
})

test('groups and their members are bounded; a peer that closes is no longer a member', (t) => {
  const x = make(t, { MAX_GROUPS: 2, MAX_GROUP_MEMBERS: 2 })
  x.core.join(g)
  x.core.join(a.format(a.groupAddress('two')))
  t.exception(() => x.core.join(a.format(a.groupAddress('three'))), /at most 2/)
  x.out(JOIN)
  t.is(x.core.groups.size, 2, 'nor does a program\'s join go past the bound')
  const conns = [2, 3, 4].map((n) => { x.clock.t += 10; return x.swarm.connect(n, [topic]) })
  t.alike(x.core.state().groups[0].members, [addrOf(3), addrOf(4)], 'full: the one heard from longest ago made room')
  conns[1].destroy()
  t.alike(x.core.state().groups[0].members, [addrOf(4)])
})

test('a full group makes room: one known only by its hello before one found on the topic, the one heard from longest ago first', (t) => {
  const x = make(t, { MAX_GROUP_MEMBERS: 3 })
  x.core.join(g)
  const say = (c, n) => c.message(pk.hello(a.parse(addrOf(n)), G))
  const at = (n) => { x.clock.t += 10; const c = x.swarm.connect(n); say(c, n); return c }
  x.swarm.connect(2, [topic]) // found on the topic, and then quiet
  const three = at(3); at(4)
  x.clock.t += 10; say(three, 3) // three is heard again: four is now the hello heard from longest ago
  const five = at(5)
  const members = () => x.core.state().groups[0].members
  t.alike(members(), [addrOf(2), addrOf(3), addrOf(5)], 'a newcomer by hello puts out the hello heard from longest ago, not the quiet one found on the topic')
  x.clock.t += 10
  x.swarm.connect(6, [topic])
  t.alike(members(), [addrOf(2), addrOf(5), addrOf(6)], 'so does a newcomer found on the topic')
  x.out(udp(x.me, g, 4242, 4242))
  t.is(five.sent.length, 2, 'a member gets the group\'s packets')
  t.is(three.sent.filter((b) => !isHello(b)).length, 0, 'one put out does not')
})

test('ping to a group we are in is answered by the kernel, so it is let in', (t) => {
  const x = make(t)
  x.core.join(g)
  const peer = x.swarm.connect(2, [topic])
  peer.message(icmp(addrOf(2), g, 128, 1))
  t.is(x.tunnel.got.length, 1)
})

test('a peer put out to make room is out of its groups at once, though its connection closes later', (t) => {
  const x = make(t, { MAX_PEERS: 1 })
  x.core.join(g)
  const first = x.swarm.connect(2, [topic])
  first.slow = true
  x.clock.t += 10
  const second = x.swarm.connect(3, [topic])
  t.is(first.destroyed, true)
  t.alike(x.core.state().groups[0].members, [addrOf(3)])
  x.out(udp(x.me, g, 4242, 4242))
  t.is(second.sent.length, 2, 'the hello and the packet')
  first.emit('close')
  t.is(x.core.peers.size, 1, 'the late close changes nothing')
})

test('a group looks again: soon at first, then every half minute; every minute when it has company', (t) => {
  const x = make(t)
  x.core.join(g)
  const d = x.swarm.live(topic)[0]
  const looks = []
  for (let s = 1; s <= 120; s++) { x.clock.t += 1000; const before = d.refreshed; x.core.sweep(); if (d.refreshed > before) looks.push(s) }
  t.alike(looks, [4, 12, 28, 58, 88, 118], 'two machines that join at the same moment both miss each other the first time')
  x.swarm.connect(2, [topic])
  for (let s = 0; s < 120; s++) { x.clock.t += 1000; x.swarm.connect(2).message(pk.hello(a.parse(addrOf(2)), G)); x.core.sweep() }
  t.is(d.refreshed, 8, 'with a member too: whoever joins later may be unable to connect to us, only we to them')
})
