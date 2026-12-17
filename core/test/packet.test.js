const test = require('brittle')
const p = require('../lib/packet')
const a = require('../lib/address')
const { ip6, udp, tcp, icmp, ext, ports } = require('./helpers')

const A = '2001:2b::a'
const B = '2001:2b::b'

test('reads addresses, protocol and ports', (t) => {
  const u = p.parse(udp(A, B, 1000, 53))
  t.is(u.src, A); t.is(u.dst, B); t.is(u.proto, 'udp'); t.is(u.sport, 1000); t.is(u.dport, 53)
  const c = p.parse(tcp(A, B, 4000, 8080))
  t.is(c.proto, 'tcp'); t.is(c.sport, 4000); t.is(c.dport, 8080)
  const e = p.parse(icmp(A, B, 128, 77))
  t.is(e.proto, 'icmp'); t.is(e.type, 128); t.is(e.id, 77)
})

test('what is not a whole IPv6 packet is not parsed', (t) => {
  t.is(p.parse(Buffer.alloc(0)), null)
  t.is(p.parse(Buffer.alloc(39, 0x60)), null)
  const v4 = udp(A, B, 1, 2); v4[0] = 0x45
  t.is(p.parse(v4), null, 'IPv4')
  const short = udp(A, B, 1, 2).subarray(0, 45)
  t.is(p.parse(short), null, 'shorter than its own length field')
})

test('extension headers are walked to the upper layer', (t) => {
  const inner = ports(1000, 53, 12)
  const pkt = ip6(A, B, 0, Buffer.concat([ext(60, 8), ext(17, 16), inner]))
  const u = p.parse(pkt)
  t.is(u.proto, 'udp'); t.is(u.dport, 53)
})

test('when the upper layer cannot be found, the protocol is unknown', (t) => {
  t.is(p.parse(ip6(A, B, 44, Buffer.concat([ext(17, 8), ports(1, 2, 12)]))).proto, null, 'a fragment')
  t.is(p.parse(ip6(A, B, 50, Buffer.alloc(24))).proto, null, 'ESP')
  t.is(p.parse(ip6(A, B, 0, ext(17, 8))).proto, null, 'header runs past the end')
  t.is(p.parse(ip6(A, B, 17, Buffer.alloc(3))).proto, null, 'UDP too short for its ports')
  let chain = ports(1, 2, 12)
  for (let i = 0; i < 12; i++) chain = Buffer.concat([ext(i === 0 ? 17 : 60, 8), chain])
  t.is(p.parse(ip6(A, B, 60, chain)).proto, null, 'too many headers')
  t.is(p.parse(ip6(A, B, 132, Buffer.alloc(20))).proto, null, 'a protocol core does not know (SCTP)')
})

test('a packet with no next header is recognised (the group hello)', (t) => {
  const g = a.groupAddress('garden')
  const h = p.parse(p.hello(a.parse(A), g))
  t.is(h.proto, 'none'); t.is(h.src, A); t.is(h.dst, a.format(g))
})

// captured on Linux 6.8 from a tun device: join, then leave, of ff15:1111:2222:3333:4444:5555:6666:7777
const JOIN = '6000000000240001fe8000000000000093bc594f01808158ff0200000000000000000000000000163a000502000001008f0022360000000104000000ff151111222233334444555566667777'
const LEAVE = '6000000000240001fe8000000000000093bc594f01808158ff0200000000000000000000000000163a000502000001008f0023360000000103000000ff151111222233334444555566667777'
const STILL = '6000000000240001fe80000000000000218511fb7335d082ff0200000000000000000000000000163a000502000001008f001ce20000000102000000ff151111222233334444555566667777'

test('the kernel\'s membership reports are read: joined, left, still a member', (t) => {
  const G = 'ff15:1111:2222:3333:4444:5555:6666:7777'
  t.alike(p.memberships(Buffer.from(JOIN, 'hex')), [{ group: G, member: true }])
  t.alike(p.memberships(Buffer.from(LEAVE, 'hex')), [{ group: G, member: false }])
  t.alike(p.memberships(Buffer.from(STILL, 'hex')), [{ group: G, member: true }])
  t.is(p.memberships(udp(A, B, 1, 2)), null, 'not a report')
  const cut = Buffer.from(JOIN, 'hex').subarray(0, 70); cut.writeUInt16BE(30, 4)
  t.alike(p.memberships(cut), [], 'a record cut short is not read')
})

test('the membership query is one the kernel will answer', (t) => {
  const q = p.membershipQuery()
  const info = p.parse(q)
  t.is(info.src, 'fe80::1'); t.is(info.dst, 'ff02::1'); t.is(info.proto, 'icmp'); t.is(info.type, 130)
  t.is(q[7], 1, 'hop limit 1')
  t.is(q[6], 0, 'hop-by-hop first'); t.alike(q.subarray(42, 46), Buffer.from([5, 2, 0, 0]), 'router alert: MLD')
  // the checksum over pseudo-header and message comes to zero when it is right
  t.is(p.checksum(q.subarray(8, 24), q.subarray(24, 40), 58, q.subarray(48)), 0)
})

test('a routing header with segments left is unreadable; with none left it is walked', (t) => {
  const routing = (left) => { const b = ext(17, 8); b[3] = left; return b }
  t.is(p.parse(ip6(A, B, 43, Buffer.concat([routing(1), ports(1, 53, 12)]))).proto, null, 'it is not for this machine yet')
  t.is(p.parse(ip6(A, B, 43, Buffer.concat([routing(0), ports(1, 53, 12)]))).proto, 'udp')
})

// ---- refusals: what a closed port answers
const pk = p; const tcpPkt = tcp; const udpPkt = udp
const ME = '2001:2b::1'; const THEM = '2001:2b::2'
const verifies = (pkt) => pk.checksum(pkt.subarray(8, 24), pkt.subarray(24, 40), pkt[6], pkt.subarray(40)) === 0

test('a SYN to a closed port is answered with RST|ACK acknowledging it, from the port it was sent to', (t) => {
  const syn = tcpPkt(THEM, ME, 5000, 80, 0x02)
  syn.writeUInt32BE(1000, 44) // seq
  syn[52] = 5 << 4
  const s = pk.parse(syn)
  t.is(s.rst, false)
  const r = pk.reset(syn, s)
  const q = pk.parse(r)
  t.is(q.src, ME); t.is(q.dst, THEM); t.is(q.sport, 80); t.is(q.dport, 5000)
  t.is(r[53], 0x14, 'RST and ACK')
  t.is(r.readUInt32BE(44), 0, 'seq 0')
  t.is(r.readUInt32BE(48), 1001, 'acknowledges the SYN')
  t.ok(verifies(r), 'checksum')
  t.is(q.rst, true)
})

test('a segment with ACK is answered with a RST whose seq is its ack, and data is counted', (t) => {
  const seg = Buffer.concat([tcpPkt(THEM, ME, 5000, 80, 0x18), Buffer.from('hello')])
  seg.writeUInt16BE(25, 4)
  seg[52] = 5 << 4
  seg.writeUInt32BE(77, 48) // their ack
  const r = pk.reset(seg, pk.parse(seg))
  t.is(r[53], 0x04, 'RST alone')
  t.is(r.readUInt32BE(44), 77)
  t.ok(verifies(r))
  const fin = tcpPkt(THEM, ME, 5000, 80, 0x01); fin[52] = 5 << 4; fin.writeUInt32BE(0xffffffff, 44)
  t.is(pk.reset(fin, pk.parse(fin)).readUInt32BE(48), 0, 'a FIN counts one, and seq wraps')
})

test('a datagram to a closed port is answered with ICMPv6 port unreachable quoting it, within 1280 bytes', (t) => {
  const d = udpPkt(THEM, ME, 6000, 4242)
  const r = pk.unreachable(d, pk.parse(d))
  const q = pk.parse(r)
  t.is(q.src, ME); t.is(q.dst, THEM); t.is(q.proto, 'icmp'); t.is(q.type, 1)
  t.is(r[41], 4, 'code 4: port unreachable')
  t.alike(r.subarray(48), d, 'the whole datagram quoted')
  t.ok(verifies(r))
  const big = Buffer.concat([udpPkt(THEM, ME, 6000, 4242), Buffer.alloc(1300)])
  big.writeUInt16BE(big.length - 40, 4)
  const rb = pk.unreachable(big, pk.parse(big))
  t.is(rb.length, 1280)
  t.ok(verifies(rb))
})
