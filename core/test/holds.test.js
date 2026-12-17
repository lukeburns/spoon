// What a web page's helper needs of the daemon: groups per context, the main
// context kept out of a group a context joined, and openings held by a session
// that end with it.
const test = require('brittle')
const http = require('http')
const crypto = require('hypercore-crypto')
const a = require('../lib/address')
const pk = require('../lib/packet')
const { Contexts } = require('../lib/contexts')
const { Filter } = require('../lib/filter')
const { createControl } = require('../lib/control')
const { defaults } = require('../lib/limits')
const { FakeSwarm, FakeTunnel, addrOf } = require('./fakes')
const { udp } = require('./helpers')

const SEED = Buffer.alloc(32, 9)
// captured on Linux 6.8: the kernel's reports for K (see core-groups.test.js)
const K = 'ff15:1111:2222:3333:4444:5555:6666:7777'
const kTopic = a.groupTopic(a.parse(K))
const report = (type) => Buffer.from('6000000000240001fe8000000000000093bc594f01808158ff0200000000000000000000000000163a000502000001008f00223600000001' + type + '000000ff151111222233334444555566667777', 'hex')
const JOIN = report('04'); const STILL = report('02'); const LEAVE = report('03')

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

test('a context joins a group as itself: its own rendezvous, hellos and sends', (t) => {
  const x = machine(t)
  const garden = x.m.add('garden').address
  t.is(x.m.join(K, null, garden), K)
  t.is(x.swarms[1].live(kTopic).length, 1, "garden's swarm meets the group")
  t.is(x.swarms[0].live(kTopic).length, 0, 'the main one does not')
  const member = x.swarms[1].connect(2, [kTopic])
  const hello = pk.parse(member.sent[0])
  t.is(hello.src, garden, 'the hello is from garden')
  x.out(udp(garden, K, 47474, 47474))
  t.is(member.sent.length, 2, "garden's datagram to the group goes to its members")
  t.is(x.m.main.groups.size, 0, 'the main address is not in it (until a program here speaks from it there: below)')
  t.alike(x.m.state().contexts[0].groups.map((g) => [g.address, g.members]), [[K, [addrOf(2)]]])
  x.m.leave(K, garden)
  t.is(x.swarms[1].live(kTopic).length, 0)
})

test("the kernel's report of a group a context joined does not draw the main context in", (t) => {
  const x = machine(t)
  const garden = x.m.add('garden').address
  x.m.join(K, null, garden) // the helper asks first, then joins in the kernel
  x.out(JOIN); x.out(STILL)
  t.is(x.m.main.groups.size, 0, 'main is not in the group')
  t.is(x.swarms[0].live(kTopic).length, 0, 'and does not meet it')
  x.out(LEAVE)
  x.m.leave(K, garden)
  x.out(JOIN)
  t.is(x.m.main.groups.size, 1, 'once no context is in it, a program here joining it is the main address again')
})

test('a program here speaking from the main address in a group a context is in: main is in it too, as a report would say', (t) => {
  const x = machine(t)
  const garden = x.m.add('garden').address
  x.m.join(K, null, garden)
  x.out(JOIN) // the page's join: the kernel says nothing more when a native program joins too
  t.is(x.m.main.groups.size, 0)
  x.out(udp(x.me, K, 4299, 4299))
  t.is(x.m.main.groups.size, 1, 'its datagram is the sign')
  t.is(x.swarms[0].live(kTopic).length, 1, 'and main meets the group')
  t.is(x.m.main.unsent['group not joined'], undefined)
  t.ok(x.m.main.groups.get(K).reported > 0, 'kept as a program\'s, and let go when it is idle')
  const workshop = x.m.add('workshop').address
  x.out(udp(workshop, K, 4299, 4299))
  t.is(x.m.cores.find((c) => c.address === workshop).groups.size, 0, 'only main: a context joins only when asked')
})

test('main stays in a group it was already in, or was asked into', (t) => {
  const x = machine(t)
  const garden = x.m.add('garden').address
  x.out(JOIN)
  x.m.join(K, null, garden)
  x.out(STILL)
  t.is(x.m.main.groups.get(K).reported > 0, true, 'already in by report: kept, and renewed')
  t.is(x.swarms[0].live(kTopic).length, 1)
  x.out(LEAVE); x.m.leave(K)
  t.is(x.m.main.groups.size, 0)
  x.m.join(K)
  x.out(JOIN)
  t.is(x.m.main.groups.get(K).asked, true, 'asked: in it whatever the reports say')
})

test('to a group, a datagram is let in only where this address itself speaks in it', (t) => {
  const f = new Filter({ ...defaults }, () => 1e6)
  const C1 = addrOf(5); const C2 = addrOf(6)
  f.sent({ ...pk.parse(udp(C1, K, 47474, 47474)) }, true)
  t.is(f.admit(pk.parse(udp(addrOf(2), K, 1, 47474)), true, [], C1), null, 'to the context that spoke there')
  t.is(f.admit(pk.parse(udp(addrOf(2), K, 1, 47474)), true, [], C2), 'port not open', 'not to another one in the same group')
})

test('a session holds what it opened; two holders of one port, and it closes when the last goes', (t) => {
  const x = machine(t)
  x.m.begin('s1'); x.m.begin('s2')
  const garden = x.m.add('garden', 's1').address
  x.m.open('tcp', 80, garden, 's1')
  x.m.open('tcp', 80, garden, 's1') // a second tab of the same site
  x.m.open('tcp', 80, garden, 's2')
  const open = () => x.m.filter.state(garden).open.length
  x.m.close('tcp', 80, garden, 's1')
  t.is(open(), 1, 'one of s1\'s two is closed; still open')
  x.m.end('s2')
  t.is(open(), 1, 's2 gone; s1 still holds it')
  x.m.close('tcp', 80, garden, 's1')
  t.is(open(), 0, 'the last holder closed it')
  x.m.close('tcp', 80, garden, 's1')
  t.is(open(), 0, 'closing again changes nothing')
})

test('when a session ends, its ports close, its groups are left, and contexts only it held go', async (t) => {
  const x = machine(t, { CONTEXT_LINGER_MS: 10 })
  x.m.begin('s1')
  const web = x.m.add('web:http://localhost:8001', 's1').address
  const native = x.m.add('garden').address
  x.m.add('garden', 's1')
  x.m.open('udp', 47474, web, 's1')
  x.m.join(K, null, web, 's1')
  x.m.open('tcp', 81, native, 's1')
  x.m.open('tcp', 82, native)
  x.m.end('s1')
  t.alike(x.m.state().contexts.map((c) => c.label), ['garden'], "the session's own context went; the native one stays")
  t.alike(x.m.filter.state(native).open, [{ proto: 'tcp', port: 82 }], "the session's port on it closed, the API's stays")
  t.is(x.swarms[1].live(kTopic).length, 0, 'its group was left')
  await new Promise((resolve) => setTimeout(resolve, 30))
  t.alike(x.tunnel.addresses, [native])
  t.is(x.m.add('web:http://localhost:8001').address, web, 'asked again: the same address')
  t.exception(() => x.m.open('tcp', 1, web, 's1'), /session/, 'an ended session holds nothing more')
})

test('a context a session asked for is released when it lets go, unless someone else holds it', (t) => {
  const x = machine(t)
  x.m.begin('s1'); x.m.begin('s2')
  x.m.add('web:a', 's1'); x.m.add('web:a', 's2')
  x.m.release('web:a', 's1')
  t.is(x.m.labels.size, 1, 's2 still holds it')
  x.m.release('web:a', 's2')
  t.is(x.m.labels.size, 0)
  x.m.add('garden')
  x.m.release('garden', 's1')
  t.is(x.m.labels.size, 1, 'a session cannot let go of what it does not hold')
})

test('the control API: a session is a held-open request; what it holds ends with it', async (t) => {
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
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/session', headers: { Host: '127.0.0.1:' + port } })
  req.end()
  const res = await new Promise((resolve) => req.on('response', resolve))
  const session = await new Promise((resolve) => res.once('data', (d) => resolve(JSON.parse(d).session)))
  t.ok(/^[0-9a-f]{32}$/.test(session))
  const web = (await call('/api/context', { label: 'web:x', session })).json.address
  t.is((await call('/api/open', { proto: 'tcp', port: 80, address: web, session })).status, 200)
  const joined = await call('/api/join', { group: K, address: web, session })
  t.alike(joined.json.contexts[0].groups.map((g) => g.address), [K])
  t.is((await call('/api/open', { proto: 'tcp', port: 80, address: web, session: 'f'.repeat(32) })).status, 400, 'no such session')
  t.is((await call('/api/context/release', { label: 'web:x', session })).status, 200)
  t.is(x.m.labels.size, 0, 'released: gone, with its port and group')
  t.alike(x.m.filter.state(web).open, [])
  await call('/api/context', { label: 'web:x', session })
  await call('/api/open', { proto: 'tcp', port: 80, address: web, session })
  req.destroy()
  await new Promise((resolve) => setTimeout(resolve, 50))
  t.is(x.m.labels.size, 0, 'the request closed: everything it held is gone')
  t.alike(x.m.filter.state(web).open, [])
})

test("a member's datagram reaches the tunnel once, though it comes to each of our addresses in the group", (t) => {
  const x = machine(t)
  const one = x.m.add('one').address; const two = x.m.add('two').address
  x.m.join(K, null, one); x.m.join(K, null, two)
  x.m.open('udp', 47474, one); x.m.open('udp', 47474, two)
  const toOne = x.swarms[1].connect(2, [kTopic]); const toTwo = x.swarms[2].connect(2, [kTopic])
  const line = udp(addrOf(2), K, 47474, 47474)
  x.tunnel.got.length = 0
  toOne.message(line); toTwo.message(line)
  t.is(x.tunnel.got.length, 1, 'the kernel hands it to every program in the group, so one is enough')
  toTwo.message(line); toOne.message(line)
  t.is(x.tunnel.got.length, 2, 'said again, it is delivered again')
  toTwo.message(line)
  t.is(x.tunnel.got.length, 3, 'a copy lost on the way to one address still arrives by the other')
  x.clock.t += 5000
  toOne.message(line)
  t.is(x.tunnel.got.length, 4, 'and an old count does not silence a later datagram')
})

// Goodbye: when a page's helper is killed, the kernel's FIN or RST for each of its
// connections comes out of the tunnel from the page's address just as the session
// ends. The context stays a moment, so they reach the peer.
test('a context nobody holds any more lingers, so what its programs say last gets out; asked again, it stays', async (t) => {
  const x = machine(t, { CONTEXT_LINGER_MS: 30 })
  x.m.begin('s1')
  const web = x.m.add('web:x', 's1').address
  const core = x.m.cores.find((c) => c.address === web)
  const b = x.swarms[1].connect(2, [a.locateTopic(a.parse(addrOf(2)))])
  x.m.end('s1')
  t.alike(x.m.state().contexts, [], 'no longer listed')
  t.ok(x.tunnel.addresses.includes(web), 'but its address is still here')
  x.out(udp(web, addrOf(2), 4000, 4001))
  t.is(b.sent.length, 1, 'and what comes from it still reaches its peers')
  t.is(core.peers.size, 1)
  await new Promise((resolve) => setTimeout(resolve, 60))
  t.absent(x.tunnel.addresses.includes(web), 'then it goes')
  t.is(core.peers.size, 0)

  x.m.begin('s2')
  const again = x.m.add('web:y', 's2').address
  x.m.end('s2')
  t.is(x.m.add('web:y').address, again, 'asked again while it lingers')
  await new Promise((resolve) => setTimeout(resolve, 60))
  t.ok(x.tunnel.addresses.includes(again), 'it stays')
  t.alike(x.m.state().contexts.map((c) => c.label), ['web:y'])
})

test('lingering contexts count against the bound; a full machine lets the oldest go at once', (t) => {
  const x = machine(t, { CONTEXT_LINGER_MS: 60e3, MAX_CONTEXTS: 2 })
  x.m.begin('s')
  const first = x.m.add('one', 's').address
  x.m.add('two', 's')
  x.m.release('one', 's'); x.m.release('two', 's')
  x.m.add('three')
  t.absent(x.tunnel.addresses.includes(first), 'the oldest went to make room')
  t.is(x.tunnel.addresses.length, 2)
})
