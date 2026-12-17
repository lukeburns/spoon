// The example page's own blake3 and group rule agree with the daemon's.
const test = require('brittle')
const { blake3: noble } = require('@noble/hashes/blake3')
const a = require('../core/lib/address')
const { groupAddress, blake3 } = require('../examples/pages/find/group')

test("the page's group address for a word is the daemon's", (t) => {
  for (const word of ['garden', '', 'a', 'jardín 🌱', 'x'.repeat(63), 'y'.repeat(64), 'z'.repeat(65), 'w'.repeat(1024)]) {
    t.alike(Buffer.from(blake3(Buffer.from(word))), Buffer.from(noble(Buffer.from(word))), 'blake3 of ' + word.length + ' characters')
    t.is(groupAddress(word), a.format(a.groupAddress(word)))
  }
  t.exception(() => blake3(new Uint8Array(1025)), /at most 1024/)
})
