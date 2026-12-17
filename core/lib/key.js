'use strict'
// This machine's Ed25519 key pair, from a 32-byte seed kept in <home>/key (0600);
// and the key pairs of its contexts, derived from that seed.
const fs = require('fs')
const path = require('path')
const crypto = require('hypercore-crypto')
const { blake3 } = require('@noble/hashes/blake3')

const LABEL_CONTEXT = 'spoon/core/label/v1'
const MAX_LABEL = 64 // bytes of UTF-8

function loadKeyPair (home) {
  const file = path.join(home, 'key')
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32), { mode: 0o600, flag: 'wx' })
  fs.chmodSync(file, 0o600)
  const seed = fs.readFileSync(file)
  if (seed.length !== 32) throw new Error('key file ' + file + ' is not a 32-byte seed; move it away to make a new key')
  return { ...crypto.keyPair(seed), seed }
}

function checkLabel (label) {
  if (typeof label !== 'string' || label.length === 0 || Buffer.byteLength(label) > MAX_LABEL) throw new Error('a label is 1 to ' + MAX_LABEL + ' bytes of text')
  return label
}

// A context's key pair: its seed is blake3 of (context string, label) keyed by the
// main secret seed. The same label gives the same key after a restart, and nobody
// without the seed can compute it, from the main public key or otherwise.
function deriveKeyPair (seed, label) {
  // (a copy of the key: blake3 wipes the one it is given)
  const child = Buffer.from(blake3(Buffer.concat([Buffer.from(LABEL_CONTEXT), Buffer.from(checkLabel(label))]), { key: Buffer.from(seed) }))
  return crypto.keyPair(child)
}

module.exports = { loadKeyPair, deriveKeyPair, checkLabel, LABEL_CONTEXT, MAX_LABEL }
