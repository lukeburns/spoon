'use strict'
// macOS puts four bytes before every packet on a utun: the address family.
const AF_INET = 2
const AF_INET6 = 30
const family = (f) => { const b = Buffer.alloc(4); b.writeUInt32BE(f); return b }
const V4 = family(AF_INET)
const V6 = family(AF_INET6)

const frame = (packet) => Buffer.concat([packet[0] >>> 4 === 6 ? V6 : V4, packet])
const unframe = (buf) => (buf.length > 4 ? buf.subarray(4) : null)

module.exports = { frame, unframe }
