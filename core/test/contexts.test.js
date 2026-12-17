// Several contexts on one tunnel: each its own key, address, announcement, peers
// and ports; the machine's bounds for all of them together.
const test = require('brittle')
const http = require('http')
const crypto = require('hypercore-crypto')
const z32 = require('z32')
const a = require('../lib/address')
const { Contexts } = require('../lib/contexts')
const { createControl } = require('../lib/control')
const { deriveKeyPair } = require('../lib/key')
const { defaults } = require('../lib/limits')
const { FakeSwarm, FakeTunnel, addrOf } = require('./fakes')
const { tcp, udp, icmp } = require('./helpers')
const pk = require('../lib/packet')
const { HERE } = require('../lib/here')

// The checksum over a packet that holds a right one comes to nothing.
const sound = (b) => pk.checksum(b.subarray(8, 24), b.subarray(24, 40), b[6], b.subarray(40)) === 0

const SEED = Buffer.alloc(32, 9)
const locate = (address) => a.locateTopic(a.parse(address))
const addressOf = (label) => a.format(a.addressFromKey(deriveKeyPair(SEED, label).publicKey))

function machine (t, over = {}) {
  const clock = { t: 1e6 }
  const swarms = []
  const makeSwarm = (kp) => { const s = new FakeSwarm(kp.publicKey); swarms.push(s); return s }
  const tunnel = new FakeTunnel()
  const keyPair = { ...crypto.keyPair(SEED), seed: SEED }
  const m = new Contexts({ keyPair, swarm: makeSwarm(keyPair), makeSwarm, tunnel, limits: { ...defaults, ...over }, now: () => clock.t })
  m.start()
  t.teardown(() => m.stop())
  return { m, swarms, tunnel, clock, me: m.main.address, out: (pkt) => tunnel.emit('packet', pkt) }
}

test('a web context says which origin it is for; a hashed one, only if the origin told fits', (t) => {
  const x = machine(t)
  const origin = 'http://hyp' + 'y'.repeat(52)
  const label = 'web:#' + require('crypto').createHash('sha256').update(origin).digest('base64url')
  t.is(x.m.add(label).origin, undefined, 'not told')
  t.is(x.m.add(label, 'api', 'http://bank.example').origin, undefined, 'another site\'s name is not believed')
  t.is(x.m.add(label, 'api', origin).origin, origin)
  t.is(x.m.add(label, 'api', 'http://bank.example').origin, origin, 'and stays')
  t.is(x.m.add('web:~made').origin, undefined, 'a page\'s address: not told')
  t.is(x.m.add('web:~made', 'api', 'https://example.com').origin, 'https://example.com', 'told, and it is the helper that tells')
  t.is(x.m.add('web:http://localhost:8001').origin, 'http://localhost:8001')
  t.is(x.m.add('garden', 'api', 'http://bank.example').origin, undefined, 'a program is no site')
  t.is(x.m.state().contexts[0].origin, origin)
})

test('a label is a context of its own: its address, its key, its own announcement', (t) => {
  const x = machine(t)
  const garden = x.m.add('garden')
  t.is(garden.label, 'garden')
  t.is(garden.address, addressOf('garden'))
  t.is(garden.key, z32.encode(deriveKeyPair(SEED, 'garden').publicKey))
  t.not(garden.address, x.me)
  t.alike(x.m.add('garden'), garden, 'asked again, the same context')
  t.is(x.swarms.length, 2, 'one swarm for the main context, one for the label')
  t.alike(x.tunnel.addresses, [garden.address], 'the tunnel carries its address')
  t.alike(x.swarms[1].live(locate(garden.address)).map((d) => d.opts), [{ server: true, client: false }], 'it announces itself, with its own key')
  t.is(x.swarms[0].live(locate(garden.address)).length, 0, 'the main context does not announce it')
  t.is(x.swarms[1].live(locate(x.me)).length, 0, 'nor it the main one')
  t.not(x.m.add('workshop').address, garden.address)
})

test('contexts: bounded in number; a label in length', (t) => {
  const x = machine(t, { MAX_CONTEXTS: 2 })
  x.m.add('a'); x.m.add('b')
  t.exception(() => x.m.add('c'), /at most 2/)
  try { x.m.add('c') } catch (err) { t.is(err.code, 'FULL', 'with a code a program can read') }
  x.m.add('a')
  for (const bad of ['', ['a'], 'x'.repeat(65), 5, undefined]) t.exception(() => x.m.add(bad), /label/)
})

test('a packet leaves by the context whose address is its source', (t) => {
  const x = machine(t)
  const garden = x.m.add('garden').address
  x.out(icmp(garden, addrOf(2), 128, 1))
  t.is(x.swarms[1].live(locate(addrOf(2))).length, 1, "garden looks it up, with garden's key")
  t.is(x.swarms[0].live(locate(addrOf(2))).length, 0)
  const conn = x.swarms[1].connect(2, [locate(addrOf(2))])
  t.is(conn.sent.length, 1, 'and sends it to them')
  x.out(icmp(x.me, addrOf(2), 128, 2))
  t.is(x.swarms[0].live(locate(addrOf(2))).length, 1, 'the main address uses its own connection')
  t.is(conn.sent.length, 1)
  x.out(icmp(addrOf(3), addrOf(2), 128, 3))
  t.is(x.m.state().unsent['wrong source'], 1, 'from an address that is nobody here: counted once')
  x.out(udp(garden, a.format(a.groupAddress('garden')), 5, 5))
  t.is(x.m.labels.get('garden').state().unsent['group not joined'], 1, 'a context sends only to groups it joined itself')
})

test("on a context's connection, only packets for that context get in; ports are per context", (t) => {
  const x = machine(t)
  const garden = x.m.add('garden').address
  const workshop = x.m.add('workshop').address
  x.m.open('tcp', 80, garden)
  x.m.open('tcp', 81)
  const toGarden = x.swarms[1].connect(2)
  toGarden.message(tcp(addrOf(2), garden, 5000, 80))
  t.is(x.tunnel.got.length, 1, 'to the port garden opened')
  toGarden.message(tcp(addrOf(2), x.me, 5000, 81))
  toGarden.message(tcp(addrOf(2), workshop, 5000, 80))
  t.is(x.tunnel.got.length, 1, 'nothing for another context comes in on its connection')
  t.is(x.m.state().filter.reasons['not for this machine'], 2)
  const toWorkshop = x.swarms[2].connect(2)
  toWorkshop.message(tcp(addrOf(2), workshop, 5000, 80))
  t.is(x.m.state().filter.reasons['port not open'], 1, 'tcp 80 opened on garden is closed on workshop')
  toWorkshop.message(tcp(addrOf(2), workshop, 5000, 81))
  t.is(x.m.state().filter.reasons['port not open'], 2, 'and 81 opened on the main address too')
  t.exception(() => x.m.open('tcp', 82, addrOf(5)), /not an address of this machine/)
  const s = x.m.state()
  t.alike(s.filter.open, [{ proto: 'tcp', port: 81 }], 'the main context\'s ports')
  t.alike(s.contexts.map((c) => [c.label, c.open]), [['garden', [{ proto: 'tcp', port: 80 }]], ['workshop', []]])
  t.alike(s.contexts[0].peers.map((p) => p.address), [addrOf(2)], 'each context lists its own peers')
  t.alike(s.peers, [])
})

test('the bounds on peers and lookups hold for the machine, not each context', (t) => {
  const x = machine(t, { MAX_PEERS: 2, MAX_LOOKUPS: 1 })
  const garden = x.m.add('garden').address
  const s1 = x.swarms[0].connect(2)
  x.swarms[0].connect(3)
  x.out(icmp(garden, addrOf(4), 128, 1))
  x.swarms[1].connect(4, [locate(addrOf(4))])
  t.is(s1.destroyed, true, "garden's wanted peer put out the main context's oldest stranger")
  t.is(x.m.cores.reduce((n, c) => n + c.peers.size, 0), 2)
  x.out(icmp(x.me, addrOf(6), 128, 1))
  x.out(icmp(garden, addrOf(7), 128, 1))
  t.is(x.m.labels.get('garden').state().unsent['too many lookups'], 1)
})

test('removing a context: its address, announcement, peers and ports go (after a moment); its packets are nobody\'s', async (t) => {
  const x = machine(t, { CONTEXT_LINGER_MS: 10 })
  const garden = x.m.add('garden').address
  x.m.open('tcp', 80, garden)
  const conn = x.swarms[1].connect(2)
  x.m.remove('garden')
  t.alike(x.m.filter.state(garden).open, [], 'its ports close at once')
  await new Promise((resolve) => setTimeout(resolve, 30))
  t.is(conn.destroyed, true)
  t.is(x.swarms[1].destroyed, true)
  t.is(x.swarms[1].live(locate(garden)).length, 0)
  t.alike(x.tunnel.addresses, [])
  t.alike(x.m.state().contexts, [])
  t.alike(x.m.filter.state(garden).open, [], 'its ports are closed')
  x.out(icmp(garden, addrOf(2), 128, 1))
  t.is(x.m.state().unsent['wrong source'], 1)
  x.m.remove('garden')
  t.is(x.m.add('garden').address, garden, 'asked for again, the same address')
})

test('the control API: create, list, open at an address, remove', async (t) => {
  const x = machine(t)
  const server = createControl({ core: x.m })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.teardown(() => server.close())
  const port = server.address().port
  const call = (path, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers: { Host: '127.0.0.1:' + port } }, (res) => {
      let text = ''
      res.on('data', (d) => { text += d })
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }))
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
  const made = await call('/api/context', { label: 'garden' })
  t.alike(made.json, { label: 'garden', address: addressOf('garden'), key: z32.encode(deriveKeyPair(SEED, 'garden').publicKey) })
  t.is((await call('/api/context', { label: 'workshop' })).json.address, addressOf('workshop'))
  t.is((await call('/api/context', { label: '' })).status, 400)
  const opened = await call('/api/open', { proto: 'tcp', port: 80, address: made.json.address })
  t.alike(opened.json.contexts[0].open, [{ proto: 'tcp', port: 80 }])
  t.alike(opened.json.filter.open, [], 'not at the main address')
  t.is((await call('/api/open', { proto: 'tcp', port: 80, address: '2001:db8::1' })).status, 400)
  const removed = await call('/api/context/remove', { label: 'garden' })
  t.alike(removed.json.contexts.map((c) => c.label), ['workshop'])
})

test('two contexts of one machine are never peers: the kernel already carries packets between them', (t) => {
  const x = machine(t)
  x.m.add('garden')
  const topic = a.groupTopic(a.parse('ff15::1'))
  x.m.join('ff15::1')
  const garden = deriveKeyPair(SEED, 'garden').publicKey
  const conn = x.swarms[0].connect(garden, [topic])
  t.ok(conn.destroyed, 'the connection is closed')
  t.ok(conn.info.banned, 'and not tried again')
  t.alike(x.m.state().peers, [])
  t.alike(x.m.state().groups[0].members, [], 'so a datagram to the group is not sent to it a second time')
})

// macOS puts these on the tunnel (Linux never does): they belong to this machine.
test('a packet from one of our addresses to another, or to itself, is handed back to the kernel', async (t) => {
  const x = machine(t, { CONTEXT_LINGER_MS: 10 })
  const garden = x.m.add('garden').address
  const own = [tcp(x.me, garden, 5000, 4300), tcp(garden, x.me, 4300, 5000), tcp(x.me, x.me, 5000, 80), udp(garden, garden, 5, 6)]
  for (const pkt of own) x.out(pkt)
  t.alike(x.tunnel.got.map((b) => [pk.parse(b).src, pk.parse(b).dst, pk.parse(b).dport]), own.map((b) => [pk.parse(b).src, pk.parse(b).dst, pk.parse(b).dport]), 'each once, whatever ports are open')
  t.ok(x.tunnel.got.every(sound), 'with its checksum finished: macOS leaves it to the loopback it never reaches')
  t.is(x.m.state().looking.length + x.m.state().contexts[0].looking.length, 0, 'nobody is looked up')
  t.alike(x.m.state().unsent, {})
  x.out(tcp(addrOf(3), garden, 5000, 80))
  t.is(x.tunnel.got.length, 4, 'not one whose source is nobody here')
  x.m.remove('garden')
  x.out(tcp(x.me, garden, 5000, 80))
  t.is(x.tunnel.got.length, 5, 'still while it lingers')
  await new Promise((resolve) => setTimeout(resolve, 30))
  x.out(tcp(x.me, garden, 5000, 80))
  t.is(x.tunnel.got.length, 5, 'nor one for an address that has gone')
})

test('the state says which ports programs listen on at each address, from a look taken after it was asked', async (t) => {
  const clock = { t: 1e6 }
  const listening = new Set()
  let reads = 0
  const keyPair = { ...crypto.keyPair(SEED), seed: SEED }
  const m = new Contexts({ keyPair, swarm: new FakeSwarm(keyPair.publicKey), makeSwarm: (kp) => new FakeSwarm(kp.publicKey), tunnel: new FakeTunnel(), limits: { ...defaults, LISTENERS_EVERY_MS: 0 }, now: () => clock.t, readListeners: async () => { reads++; return new Set(listening) } })
  m.start()
  t.teardown(() => m.stop())
  const garden = m.add('garden').address
  listening.add(m.main.address + ' tcp 80').add(garden + ' udp 4299').add(':: tcp 22')
  const server = createControl({ core: m })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.teardown(() => server.close())
  const s = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/state', headers: { Host: '127.0.0.1:' + server.address().port } }, (res) => { let x = ''; res.on('data', (d) => { x += d }); res.on('end', () => resolve(JSON.parse(x))) }))
  t.is(reads, 1)
  t.alike(s.filter.listening, [{ proto: 'tcp', port: 80 }])
  t.alike(s.filter.open, [], 'listening is not opening')
  t.alike(s.contexts[0].listening, [{ proto: 'udp', port: 4299 }])
})

test('the address that means this machine: between it and ours a packet is handed back; else it goes nowhere', (t) => {
  const x = machine(t)
  const garden = x.m.add('garden').address
  const there = addrOf('someone')
  const seen = []
  for (const core of x.m.cores) core.tunnel.on('packet', (p) => seen.push(p))
  const n = x.tunnel.got.length
  for (const [src, dst] of [[garden, HERE], [HERE, garden], [x.me, HERE], [HERE, HERE]]) x.out(tcp(src, dst, 5000, 80))
  t.is(x.tunnel.got.length, n + 4, 'handed back')
  t.ok(x.tunnel.got.slice(n).every(sound), 'with the checksum done')
  x.out(tcp(HERE, there, 80, 5000))
  t.is(x.tunnel.got.length, n + 4)
  t.is(seen.length, 0, 'no context carries it')
})
