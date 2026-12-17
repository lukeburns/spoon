'use strict'
// Packets between two peers, sealed here. @hyperswarm/secret-stream boxes datagrams
// (conn.send) with keys derived from the Noise handshake hash, which is made of
// public inputs only: anyone who saw the two handshake messages and knows the
// responder's key can open and forge them. The reliable stream's keys are sound, so
// each side writes 32 fresh random bytes on it, and the datagram keys come from both.
const sodium = require('sodium-universal')
const { blake3 } = require('@noble/hashes/blake3')

const CONTEXT = 'spoon/core/seal/v1'
const SECRET = 32
const COUNTER = 8 // in front of every datagram; the nonce is 4 zero bytes and this
const MAC = sodium.crypto_aead_chacha20poly1305_ietf_ABYTES
const OVERHEAD = COUNTER + MAC
const WINDOW = 1024 // how far behind the newest a datagram may arrive and still be taken
const LAST = 2 ** 48 // the counter is written in 6 bytes; never reached

// The key for datagrams from one side to the other: both keys and both secrets, in
// that order, so the directions and the parties cannot be confused.
const key = (fromKey, toKey, fromSecret, toSecret) =>
  Buffer.from(blake3(Buffer.concat([fromKey, toKey, fromSecret, toSecret]), { context: CONTEXT }))

class Seal {
  constructor (conn, localKey, { held = 24, onpacket = () => {}, ondrop = () => {} } = {}) {
    this.conn = conn
    this.localKey = localKey
    this.secret = Buffer.alloc(SECRET)
    sodium.randombytes_buf(this.secret)
    this.theirs = Buffer.alloc(0)
    this.tx = null
    this.rx = null
    this.next = 0 // counter of the next datagram out
    this.top = -1 // highest counter taken
    this.seen = new Float64Array(WINDOW).fill(-1) // counter n is taken iff seen[n % WINDOW] === n
    this.held = [] // packets out before the keys are agreed
    this.maxHeld = held
    this.onpacket = onpacket
    this.ondrop = ondrop
    conn.on('data', (d) => this._take(d))
    conn.on('message', (d) => { const r = this.open(d); typeof r === 'string' ? this.ondrop(r) : this.onpacket(r) })
    conn.write(this.secret)
  }

  get ready () { return this.tx !== null }

  // -> false if it was not sent or held
  send (pkt) {
    if (!this.ready) {
      if (this.held.length >= this.maxHeld) return false
      this.held.push(Buffer.from(pkt))
      return true
    }
    if (this.next >= LAST) return false
    const out = Buffer.alloc(COUNTER + pkt.length + MAC)
    out.writeUIntBE(this.next++, 2, 6)
    sodium.crypto_aead_chacha20poly1305_ietf_encrypt(out.subarray(COUNTER), pkt, null, null, nonce(out), this.tx)
    return this.conn.send(out)
  }

  // -> the packet, or why it was dropped
  open (d) {
    if (!this.ready) return 'before keys'
    if (d.length < OVERHEAD) return 'not sealed'
    const n = d.readUIntBE(2, 6)
    if (n <= this.top - WINDOW || this.seen[n % WINDOW] === n) return 'replayed'
    const pkt = Buffer.alloc(d.length - OVERHEAD)
    try {
      sodium.crypto_aead_chacha20poly1305_ietf_decrypt(pkt, null, d.subarray(COUNTER), null, nonce(d), this.rx)
    } catch { return 'not sealed' }
    // Only now: a forged counter must not move the window.
    this.seen[n % WINDOW] = n
    if (n > this.top) this.top = n
    return pkt
  }

  // Their 32 bytes, however the stream cuts them; anything more ends the connection.
  _take (d) {
    if (this.ready || this.theirs.length + d.length > SECRET) return this.conn.destroy()
    this.theirs = Buffer.concat([this.theirs, d])
    if (this.theirs.length < SECRET) return
    const them = this.conn.remotePublicKey
    this.tx = key(this.localKey, them, this.secret, this.theirs)
    this.rx = key(them, this.localKey, this.theirs, this.secret)
    for (const pkt of this.held.splice(0)) this.send(pkt)
  }
}

function nonce (d) {
  const n = Buffer.alloc(12)
  d.copy(n, 4, 0, COUNTER)
  return n
}

module.exports = { Seal, OVERHEAD, CONTEXT }
