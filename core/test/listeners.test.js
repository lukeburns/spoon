// Which programs listen at exactly one of this machine's addresses: read from the
// system, only when asked, at a bounded pace.
const test = require('brittle')
const net = require('net')
const dgram = require('dgram')
const { Listeners, fromProc, fromNetstat, systemRead } = require('../lib/listeners')

const PROC_TCP = `  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 2B000120000000000000000001000000:17D5 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0000000000000000 100 0 0 10 0
   1: 00000000000000000000000000000000:17D6 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 2 1 0000000000000000 100 0 0 10 0
   2: 2B000120000000000000000001000000:17D7 2B000120000000000000000002000000:C350 01 00000000:00000000 00:00000000 00000000     0        0 3 1 0000000000000000 100 0 0 10 0
   3: 0000000000000000FFFF00000100007F:17D8 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 4 1 0000000000000000 100 0 0 10 0
`
const PROC_UDP = `  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops
  10: 2B000120000000000000000001000000:10B3 00000000000000000000000000000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 5 2 0000000000000000 0
  11: 2B000120000000000000000001000000:10B4 2B000120000000000000000002000000:10B3 01 00000000:00000000 00:00000000 00000000     0        0 6 2 0000000000000000 0
  12: 000015FF000000000000000034120000:10B5 00000000000000000000000000000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 7 2 0000000000000000 0
`
const NETSTAT = `Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address                                 Foreign Address                               (state)
tcp46      0      0  *.6102                                        *.*                                           LISTEN
tcp6       0      0  2001:2b::1.6101                               *.*                                           LISTEN
tcp6       0      0  2001:2b::1.6103                               2001:2b::2.50000                              ESTABLISHED
tcp6       0      0  fe80::1%lo0.6104                              *.*                                           LISTEN
udp6       0      0  2001:2b::1.4275                               2001:2b::2.4275
udp6       0      0  2001:2b::1.4276                               *.*
udp46      0      0  *.4277                                        *.*
udp6       0      0  ff15::1234.4278                               *.*
Active Multipath Internet connections
Proto/ID  Flags      Local Address          Foreign Address        (state)
`

test('Linux: listening TCP and unconnected UDP at an exact address; not the wildcard, not connected, not IPv4-mapped', (t) => {
  t.alike(fromProc(PROC_TCP, 'tcp', 'LE').sort(), ['2001:2b::1 tcp 6101'])
  t.alike(fromProc(PROC_UDP, 'udp', 'LE').sort(), ['2001:2b::1 udp 4275', 'ff15::1234 udp 4277'])
})

test('macOS: the same from netstat; a scope is not part of the address', (t) => {
  t.alike(fromNetstat(NETSTAT).sort(), ['2001:2b::1 tcp 6101', '2001:2b::1 udp 4276', 'fe80::1 tcp 6104', 'ff15::1234 udp 4278'])
})

test('this computer: real sockets on ::1 are seen, the wildcard and a connected one are not', async (t) => {
  const tcp = net.createServer().listen(0, '::1')
  const wild = net.createServer().listen(0, '::')
  const u = dgram.createSocket('udp6')
  const c = dgram.createSocket('udp6')
  await Promise.all([new Promise((r) => tcp.once('listening', r)), new Promise((r) => wild.once('listening', r)), new Promise((r) => u.bind(0, '::1', r)), new Promise((r) => c.bind(0, '::1', r))])
  await new Promise((r) => c.connect(u.address().port, '::1', r))
  t.teardown(() => { tcp.close(); wild.close(); u.close(); c.close() })
  const started = process.hrtime.bigint()
  const seen = await systemRead()
  t.comment('read in ' + Number(process.hrtime.bigint() - started) / 1e6 + ' ms, ' + seen.size + ' sockets')
  t.ok(seen.has('::1 tcp ' + tcp.address().port), 'TCP listener on ::1')
  t.ok(seen.has('::1 udp ' + u.address().port), 'unconnected UDP on ::1')
  t.absent(seen.has('::1 udp ' + c.address().port), 'a connected UDP socket is not listening')
  t.absent([...seen].some((k) => k.endsWith(' tcp ' + wild.address().port)), 'the wildcard is not an address')
  const port = tcp.address().port
  await new Promise((r) => tcp.close(r))
  t.absent((await systemRead()).has('::1 tcp ' + port), 'gone when closed')
})

function fake (t, over = {}) {
  const clock = { t: 1000 }
  const x = { reads: 0, listening: new Set(), gate: null }
  const read = async () => { x.reads++; if (x.gate) await x.gate; return new Set(x.listening) }
  x.l = new Listeners({ limits: { LISTENERS_EVERY_MS: 20, LISTENERS_FRESH_MS: 100, ...over }, now: () => clock.t, read })
  x.clock = clock
  return x
}

test('nothing is read until asked; a snapshot older than the packet does not say no', async (t) => {
  const x = fake(t)
  t.is(x.reads, 0)
  t.is(x.l.knows(['::1 tcp 80'], x.clock.t), null, 'not known yet')
  await x.l.look(x.clock.t)
  t.is(x.reads, 1)
  t.is(x.l.knows(['::1 tcp 80'], x.clock.t), false)
  x.listening.add('::1 tcp 80')
  x.clock.t += 5
  t.is(x.l.knows(['::1 tcp 80'], x.clock.t), null, 'a newer packet waits for a newer look')
  await x.l.look(x.clock.t)
  t.is(x.l.knows(['::1 tcp 80'], x.clock.t), true)
  x.clock.t += 50
  t.is(x.l.knows(['::1 tcp 80'], x.clock.t), true, 'a listener seen is believed for a while')
  x.clock.t += 100
  t.is(x.l.knows(['::1 tcp 80'], x.clock.t), null, 'then looked for again')
})

test('however many ask, one read at a time, and no more often than the bound', async (t) => {
  let reads = 0; let release = null
  const read = async () => { reads++; if (release === null) await new Promise((r) => { release = r }); return new Set() }
  const l = new Listeners({ limits: { LISTENERS_EVERY_MS: 40, LISTENERS_FRESH_MS: 100 }, read })
  const first = []
  for (let i = 0; i < 50; i++) first.push(l.look(Date.now()))
  await new Promise((r) => setTimeout(r, 10))
  t.is(reads, 1, 'one read for all who asked before it began')
  const later = []
  for (let i = 0; i < 50; i++) later.push(l.look(Date.now()))
  await new Promise((r) => setTimeout(r, 10))
  t.is(reads, 1, 'none begins while one is under way')
  const t0 = Date.now()
  release()
  await Promise.all([...first, ...later])
  t.is(reads, 2, 'and one more for all who asked while it was under way')
  t.ok(Date.now() - t0 >= 15, 'which waited out the bound (40 ms from the first)')
  t.is(l.state().reads, 2)
})

test('a read that fails counts as nothing listening', async (t) => {
  const l = new Listeners({ limits: { LISTENERS_EVERY_MS: 0, LISTENERS_FRESH_MS: 100 }, now: () => 5, read: async () => { throw new Error('no') } })
  await l.look(5)
  t.is(l.knows(['::1 tcp 1'], 5), false)
})
