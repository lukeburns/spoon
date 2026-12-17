// Packet builders for tests. Checksums are left zero: nothing in core reads them.
const a = require('../lib/address')

const bytes = (x) => (Buffer.isBuffer(x) ? x : a.parse(x))

function ip6 (src, dst, nextHeader, payload, hop = 64) {
  const h = Buffer.alloc(40)
  h[0] = 0x60
  h.writeUInt16BE(payload.length, 4)
  h[6] = nextHeader
  h[7] = hop
  bytes(src).copy(h, 8)
  bytes(dst).copy(h, 24)
  return Buffer.concat([h, payload])
}
function ports (sport, dport, size) {
  const b = Buffer.alloc(size)
  b.writeUInt16BE(sport, 0)
  b.writeUInt16BE(dport, 2)
  return b
}
const udp = (src, dst, sport, dport) => ip6(src, dst, 17, ports(sport, dport, 12))
// flags: 0x02 is a SYN (opens a connection), 0x10 an ACK (part of one under way)
const tcp = (src, dst, sport, dport, flags = 0x02) => { const b = ports(sport, dport, 20); b[12] = 5 << 4; b[13] = flags; return ip6(src, dst, 6, b) }
function icmp (src, dst, type, id = 0) {
  const b = Buffer.alloc(8)
  b[0] = type
  b.writeUInt16BE(id, 4)
  return ip6(src, dst, 58, b)
}
// an extension header of `len` bytes (a multiple of 8) in front of what follows
const ext = (nextHeader, len = 8) => { const b = Buffer.alloc(len); b[0] = nextHeader; b[1] = len / 8 - 1; return b }

module.exports = { ip6, udp, tcp, icmp, ext, ports }
