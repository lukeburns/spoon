// Packets between peers are sealed by core, not by the connection's datagram box.
const test = require('brittle')
const b4a = require('b4a')
const sodium = require('sodium-universal')
const hcrypto = require('hypercore-crypto')
const UDX = require('udx-native')
const SecretStream = require('@hyperswarm/secret-stream')
const { Seal, OVERHEAD } = require('../lib/seal')
const { pair, keyOf } = require('./fakes')

// Two ends of a fake connection, each with a Seal; `got` is what each end opened.
function sealed (over = {}) {
  const [x, y] = pair(keyOf(1), keyOf(2))
  const got = { x: [], y: [] }; const drops = { x: [], y: [] }
  const sx = new Seal(x, keyOf(1), { onpacket: (p) => got.x.push(p), ondrop: (r) => drops.x.push(r), ...over })
  const sy = new Seal(y, keyOf(2), { onpacket: (p) => got.y.push(p), ondrop: (r) => drops.y.push(r), ...over })
  x.link.open()
  return { x, y, sx, sy, got, drops }
}
const pkt = (n) => { const b = Buffer.alloc(60, n); b[0] = 0x60; return b }

test('a packet sent is opened by the other end, once, at 24 bytes more', (t) => {
  const s = sealed()
  s.sx.send(pkt(1))
  t.alike(s.got.y, [pkt(1)])
  t.is(s.y.wire[0].length, 60 + 24); t.is(OVERHEAD, 24)
  t.absent(b4a.includes(s.y.wire[0], pkt(1).subarray(1, 40)), 'the packet is not on the wire as it was')
  s.sy.send(pkt(2))
  t.alike(s.got.x, [pkt(2)], 'and the other way')
})

test('a replayed and a tampered datagram are dropped, and counted', (t) => {
  const s = sealed()
  s.sx.send(pkt(1))
  s.y.emit('message', s.y.wire[0])
  s.y.link.hold = true
  s.sx.send(pkt(2))
  const d = s.y.link.held.pop()
  const bad = Buffer.from(d); bad[bad.length - 1] ^= 1
  s.y.emit('message', bad)
  const ahead = Buffer.from(d); ahead[2] ^= 1 // the counter: sealed too
  s.y.emit('message', ahead)
  s.y.emit('message', Buffer.alloc(10))
  t.is(s.got.y.length, 1)
  t.alike(s.drops.y, ['replayed', 'not sealed', 'not sealed', 'not sealed'])
  s.y.emit('message', d)
  t.alike(s.got.y[1], pkt(2), 'a forged counter did not move the window')
})

test('a datagram sent back to its sender is dropped: each direction has its own key', (t) => {
  const s = sealed()
  s.sx.send(pkt(1))
  s.x.emit('message', s.y.wire[0])
  t.is(s.got.x.length, 0)
  t.alike(s.drops.x, ['not sealed'])
})

test('reordering within the window is accepted; older than the window is not', (t) => {
  const s = sealed()
  for (let i = 0; i < 1100; i++) s.sx.send(pkt(i & 0xff))
  s.y.wire.length = 0
  s.y.link.hold = true // capture rather than deliver
  for (let i = 0; i < 1030; i++) s.sx.send(pkt(9))
  const wire = s.y.link.held.splice(0)
  s.y.link.hold = false
  const deliver = (i) => s.y.emit('message', wire[i])
  deliver(1029); deliver(1028); deliver(10); deliver(6)
  t.is(s.got.y.length, 1100 + 4, 'up to 1023 behind the newest: taken')
  deliver(6)
  deliver(5) // 1024 behind
  t.is(s.got.y.length, 1104)
  t.alike(s.drops.y, ['replayed', 'replayed'])
})

test('until the keys are agreed: a few packets out are held, packets in are dropped', (t) => {
  const [x, y] = pair(keyOf(1), keyOf(2))
  const got = []; const drops = []
  const sx = new Seal(x, keyOf(1), { held: 2 })
  const sy = new Seal(y, keyOf(2), { onpacket: (p) => got.push(p), ondrop: (r) => drops.push(r) })
  t.is(sx.send(pkt(1)), true); t.is(sx.send(pkt(2)), true)
  t.is(sx.send(pkt(3)), false, 'past the bound: not held')
  y.emit('message', Buffer.alloc(100))
  t.alike(drops, ['before keys'])
  x.link.open()
  t.alike(got, [pkt(1), pkt(2)], 'the held ones go once the keys are there')
  t.ok(sy.ready)
})

test('the 32 bytes may come in pieces; anything more ends the connection', (t) => {
  const [x] = pair(keyOf(1), keyOf(2))
  const s = new Seal(x, keyOf(1))
  const theirs = Buffer.alloc(32, 7)
  x.emit('data', theirs.subarray(0, 5)); x.emit('data', theirs.subarray(5))
  t.ok(s.ready)
  t.absent(x.destroyed)
  x.emit('data', Buffer.alloc(1))
  t.ok(x.destroyed, 'one more byte')
  const [z] = pair(keyOf(1), keyOf(2))
  const s2 = new Seal(z, keyOf(1))
  z.emit('data', Buffer.alloc(33))
  t.ok(z.destroyed, 'too many at once'); t.absent(s2.ready)
})

// The finding itself, against the real library: two secret-streams over UDX on
// loopback. The connection's datagram keys follow from its handshake hash alone.
test('an observer holding the handshake hash cannot open a packet', async (t) => {
  const udx = new UDX()
  const [ua, ub] = [udx.createSocket(), udx.createSocket()]
  ua.bind(0, '127.0.0.1'); ub.bind(0, '127.0.0.1')
  const [ra, rb] = [udx.createStream(1), udx.createStream(2)]
  ra.connect(ua, 2, ub.address().port, '127.0.0.1')
  rb.connect(ub, 1, ua.address().port, '127.0.0.1')
  const [ka, kb] = [hcrypto.keyPair(), hcrypto.keyPair()]
  const a = new SecretStream(true, ra, { keyPair: ka })
  const b = new SecretStream(false, rb, { keyPair: kb })
  a.on('error', () => {}); b.on('error', () => {})
  t.teardown(async () => { a.destroy(); b.destroy(); await ua.close(); await ub.close() })
  await Promise.all([a.opened, b.opened])

  const raw = [] // what crossed the wire as datagrams
  rb.prependListener('message', (m) => raw.push(Buffer.from(m))) // before the library opens it in place
  const got = []
  const sa = new Seal(a, ka.publicKey)
  const sb = new Seal(b, kb.publicKey, { onpacket: (p) => got.push(p) })
  await until(() => sa.ready && sb.ready)
  sa.send(pkt(42))
  await until(() => got.length === 1)
  t.alike(got[0], pkt(42), 'the peer opens it')

  // The observer: secret-stream's own datagram key, from the handshake hash.
  const [NS_INITIATOR, , NS_SEND] = hcrypto.namespace('hyperswarm/secret-stream', 3)
  const k = b4a.alloc(32)
  sodium.crypto_generichash_batch(k, [NS_INITIATOR, NS_SEND], a.handshakeHash)
  const env = raw[raw.length - 1]
  const nonce = b4a.alloc(24); nonce.set(env.subarray(0, 8))
  const inner = b4a.alloc(env.length - 24)
  t.ok(sodium.crypto_secretbox_open_easy(inner, env.subarray(8), nonce, k), 'the library\'s box opens with the hash alone')
  t.is(inner.length, 60 + OVERHEAD, 'and holds our sealed packet')
  t.absent(b4a.includes(inner, pkt(42).subarray(1, 40)), 'which it cannot read')
  const forged = new Seal(pair(kb.publicKey, ka.publicKey)[0], kb.publicKey) // posing as b
  forged.conn.emit('data', a.handshakeHash.subarray(0, 32)) // its best guess at a's secret
  t.is(forged.open(inner), 'not sealed')
})

async function until (fn) {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
}
