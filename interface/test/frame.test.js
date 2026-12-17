const test = require('brittle')
const { frame, unframe } = require('../lib/frame')

test('macOS: the address family goes before a packet, and comes off again', (t) => {
  const v6 = Buffer.alloc(40); v6[0] = 0x60
  const v4 = Buffer.alloc(20); v4[0] = 0x45
  t.is(frame(v6).readUInt32BE(0), 30)
  t.is(frame(v4).readUInt32BE(0), 2)
  t.alike(unframe(frame(v6)), v6)
  t.is(unframe(Buffer.alloc(4)), null, 'nothing after the family is no packet')
})
