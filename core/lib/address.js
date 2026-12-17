'use strict'
// Addresses, and the topics they are found under. Pure: nothing here touches the
// network or the disk, so examples/find.js may use it too.
const net = require('net')
const { blake3 } = require('@noble/hashes/blake3')

// An address is an ORCHIDv2 (RFC 7343): 28 prefix bits, a 4-bit OGA id naming the
// hash, then the middle 96 bits of hash(Context ID ‖ public key).
const PREFIX = '2001:20::/28'
const OGA_ID = 0xb // ours to define under our Context ID: blake3, 256 bits, over an Ed25519 key
// Random, as the RFC asks; says "a spoon address". Not registered with IANA.
const CONTEXT_ID = Buffer.from('c9989c017b2d43b95c58dcb4d222027d', 'hex')
const LOCATE_CONTEXT = 'spoon/core/locate/v1'
// A group is ff15 (transient multicast, site-local scope) then 112 bits of blake3(topic).
const GROUP_PREFIX = 'ff15::/16'
const GROUP_CONTEXT = 'spoon/core/group/v1'

const hash = (...parts) => Buffer.from(blake3(Buffer.concat(parts.map((p) => Buffer.from(p)))))

function addressFromKey (publicKey) {
  const out = Buffer.alloc(16)
  out[0] = 0x20; out[1] = 0x01; out[2] = 0x00; out[3] = 0x20 | OGA_ID
  hash(CONTEXT_ID, publicKey).copy(out, 4, 10, 22)
  return out
}

function groupAddress (topic) {
  const out = Buffer.alloc(16)
  out[0] = 0xff; out[1] = 0x15
  hash(String(topic)).copy(out, 2, 0, 14)
  return out
}

const locateTopic = (address) => hash(LOCATE_CONTEXT, address)
const groupTopic = (group) => hash(GROUP_CONTEXT, group)
const inPrefix = (b) => b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && (b[3] & 0xf0) === 0x20
const isGroup = (b) => b[0] === 0xff && b[1] === 0x15

// 16 bytes -> the text the kernel prints (RFC 5952).
function format (b) {
  const words = []
  for (let i = 0; i < 16; i += 2) words.push(b.readUInt16BE(i).toString(16))
  let best = -1; let bestLen = 1
  for (let i = 0; i < 8; i++) {
    let j = i
    while (j < 8 && words[j] === '0') j++
    if (j - i > bestLen) { best = i; bestLen = j - i }
  }
  if (best < 0) return words.join(':')
  return words.slice(0, best).join(':') + '::' + words.slice(best + bestLen).join(':')
}

// Text -> 16 bytes, or null for anything that is not a plain IPv6 address.
function parse (text) {
  if (typeof text !== 'string' || !net.isIPv6(text) || text.includes('%') || text.includes('.')) return null
  const [head, tail] = text.split('::')
  const a = head ? head.split(':') : []
  const b = tail ? tail.split(':') : []
  const words = tail === undefined ? a : [...a, ...Array(8 - a.length - b.length).fill('0'), ...b]
  return Buffer.from(words.map((w) => w.padStart(4, '0')).join(''), 'hex')
}

module.exports = {
  PREFIX, OGA_ID, CONTEXT_ID, LOCATE_CONTEXT, GROUP_PREFIX, GROUP_CONTEXT,
  addressFromKey, groupAddress, locateTopic, groupTopic, inPrefix, isGroup, format, parse
}
