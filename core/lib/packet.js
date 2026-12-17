'use strict'
// Reading IPv6 packets, and the three packets core itself makes. Pure.
const a = require('./address')

const HOP_BY_HOP = 0; const TCP = 6; const UDP = 17; const ROUTING = 43
const ICMP6 = 58; const NO_NEXT = 59; const DEST_OPTS = 60
const MAX_EXTENSION_HEADERS = 8
const ICMP = { ECHO_REQUEST: 128, ECHO_REPLY: 129, MLD_QUERY: 130, MLD2_REPORT: 143 }

// -> null if this is not a whole IPv6 packet; else { src, dst, srcBytes, dstBytes, proto, ... }.
// proto is 'tcp' | 'udp' (with sport, dport, opens), 'icmp' (with type, id), 'none', or null
// when the upper-layer header cannot be found: fragments, ESP, unknown protocols,
// a routing header with segments left, anything cut short. A null proto is never let in.
function parse (pkt) {
  if (!pkt || pkt.length < 40 || pkt[0] >> 4 !== 6) return null
  const end = 40 + pkt.readUInt16BE(4)
  if (end > pkt.length) return null
  const srcBytes = pkt.subarray(8, 24)
  const dstBytes = pkt.subarray(24, 40)
  const info = { src: a.format(srcBytes), dst: a.format(dstBytes), srcBytes, dstBytes, proto: null, at: 0 }
  let next = pkt[6]
  let at = 40
  for (let i = 0; i <= MAX_EXTENSION_HEADERS; i++) {
    if (next === HOP_BY_HOP || next === ROUTING || next === DEST_OPTS) {
      if (at + 8 > end) return info
      // Segments left: the packet is still on its way to another hop. Read past it
      // and a peer could hide where it is really going.
      if (next === ROUTING && pkt[at + 3] > 0) return info
      next = pkt[at]
      at += (pkt[at + 1] + 1) * 8
      continue
    }
    info.at = at
    if (next === NO_NEXT) info.proto = 'none'
    else if ((next === TCP || next === UDP) && at + 4 <= end) {
      info.proto = next === TCP ? 'tcp' : 'udp'
      info.sport = pkt.readUInt16BE(at)
      info.dport = pkt.readUInt16BE(at + 2)
      // a TCP packet that opens a connection: SYN without ACK
      info.opens = next === TCP && at + 14 <= end && (pkt[at + 13] & 0x12) === 0x02
      info.rst = next === TCP && at + 14 <= end && (pkt[at + 13] & 0x04) !== 0
    } else if (next === ICMP6 && at + 8 <= end) {
      info.proto = 'icmp'
      info.type = pkt[at]
      info.id = pkt.readUInt16BE(at + 4)
    }
    return info
  }
  return info
}

function header (src, dst, nextHeader, payloadLength, hop) {
  const h = Buffer.alloc(40)
  h[0] = 0x60
  h.writeUInt16BE(payloadLength, 4)
  h[6] = nextHeader
  h[7] = hop
  src.copy(h, 8)
  dst.copy(h, 24)
  return h
}

// "I am in this group": an IPv6 packet to the group with no next header and no
// payload. Core sends it to peers found on the group's topic and never hands one
// to the tunnel.
const hello = (src, group) => header(src, group, NO_NEXT, 0, 1)

function checksum (src, dst, nextHeader, payload) {
  const len = Buffer.alloc(8)
  len.writeUInt32BE(payload.length, 0)
  len[7] = nextHeader
  const all = Buffer.concat([src, dst, len, payload, Buffer.alloc(payload.length % 2)])
  let sum = 0
  for (let i = 0; i < all.length; i += 2) sum += all.readUInt16BE(i)
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16)
  return ~sum & 0xffff
}

// The packet with its TCP or UDP checksum worked out afresh, in place. One the
// kernel meant for loopback leaves it with only the part over the addresses done.
function finish (pkt) {
  const p = parse(pkt)
  if (!p || (p.proto !== 'tcp' && p.proto !== 'udp')) return pkt
  const body = pkt.subarray(p.at, 40 + pkt.readUInt16BE(4))
  const field = p.proto === 'tcp' ? 16 : 6
  if (body.length < field + 2) return pkt
  body.writeUInt16BE(0, field)
  body.writeUInt16BE(checksum(p.srcBytes, p.dstBytes, p.proto === 'tcp' ? TCP : UDP, body) || 0xffff, field)
  return pkt
}

// An MLDv2 general query (RFC 3810), written into our own tunnel: the kernel
// answers with a report of every group joined on the tunnel.
function membershipQuery () {
  const src = a.parse('fe80::1')
  const dst = a.parse('ff02::1')
  const routerAlert = Buffer.from([ICMP6, 0, 5, 2, 0, 0, 1, 0])
  const q = Buffer.alloc(28)
  q[0] = ICMP.MLD_QUERY
  q.writeUInt16BE(1000, 4) // answer within a second
  q[24] = 2
  q.writeUInt16BE(checksum(src, dst, ICMP6, q), 2)
  return Buffer.concat([header(src, dst, HOP_BY_HOP, routerAlert.length + q.length, 1), routerAlert, q])
}

// -> null if this is not an MLDv2 report; else [{ group, member }] for each record
// that says a group is joined (exclude mode) or left (include nothing).
function memberships (pkt) {
  const info = parse(pkt)
  if (!info || info.proto !== 'icmp' || info.type !== ICMP.MLD2_REPORT) return null
  const end = 40 + pkt.readUInt16BE(4)
  const out = []
  let at = info.at + 8
  for (let n = pkt.readUInt16BE(info.at + 6); n > 0 && at + 20 <= end; n--) {
    const type = pkt[at]
    const sources = pkt.readUInt16BE(at + 2)
    const group = a.format(pkt.subarray(at + 4, at + 20))
    if (type === 2 || type === 4) out.push({ group, member: true })
    else if ((type === 1 || type === 3) && sources === 0) out.push({ group, member: false })
    at += 20 + sources * 16 + pkt[at + 1] * 4
  }
  return out
}

// What a closed port answers (RFC 9293 3.10.7.1): to a segment with ACK, a RST whose
// sequence number is that ACK; to one without, RST|ACK acknowledging all of it.
// -> null if the TCP header is not whole.
function reset (pkt, p) {
  const end = 40 + pkt.readUInt16BE(4)
  const at = p.at
  if (at + 20 > end) return null
  const off = (pkt[at + 12] >> 4) * 4
  if (off < 20 || at + off > end) return null
  const flags = pkt[at + 13]
  const t = Buffer.alloc(20)
  t.writeUInt16BE(p.dport, 0)
  t.writeUInt16BE(p.sport, 2)
  t[12] = 5 << 4
  if (flags & 0x10) {
    t.writeUInt32BE(pkt.readUInt32BE(at + 8), 4)
    t[13] = 0x04
  } else {
    const len = end - at - off + (flags & 0x02 ? 1 : 0) + (flags & 0x01 ? 1 : 0)
    t.writeUInt32BE((pkt.readUInt32BE(at + 4) + len) >>> 0, 8)
    t[13] = 0x14
  }
  t.writeUInt16BE(checksum(p.dstBytes, p.srcBytes, TCP, t), 16)
  return Buffer.concat([header(p.dstBytes, p.srcBytes, TCP, 20, 64), t])
}

// ICMPv6 destination unreachable, port unreachable (type 1, code 4), quoting as much
// of the datagram as fits in the minimum MTU.
function unreachable (pkt, p) {
  const quote = pkt.subarray(0, Math.min(40 + pkt.readUInt16BE(4), 1280 - 48))
  const m = Buffer.alloc(8 + quote.length)
  m[0] = 1
  m[1] = 4
  quote.copy(m, 8)
  m.writeUInt16BE(checksum(p.dstBytes, p.srcBytes, ICMP6, m), 2)
  return Buffer.concat([header(p.dstBytes, p.srcBytes, ICMP6, m.length, 64), m])
}

module.exports = { parse, hello, checksum, finish, membershipQuery, memberships, reset, unreachable, ICMP }
