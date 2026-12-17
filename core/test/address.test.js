const test = require('brittle')
const { blake3 } = require('@noble/hashes/blake3')
const a = require('../lib/address')

const key = Buffer.alloc(32, 7)

test('an address is an ORCHIDv2 (RFC 7343): prefix, OGA id, middle 96 bits of hash(Context ID ‖ key)', (t) => {
  const addr = a.addressFromKey(key)
  t.is(addr.length, 16)
  t.is(addr.subarray(0, 3).toString('hex'), '200100')
  t.is(addr[3], 0x20 | a.OGA_ID)
  t.is(a.CONTEXT_ID.length, 16, 'the Context ID is 128 bits')
  const h = Buffer.from(blake3(Buffer.concat([a.CONTEXT_ID, key])))
  t.alike(addr.subarray(4), h.subarray(10, 22), 'bits 80 to 175 of 256')
  t.ok(a.inPrefix(addr))
  t.unlike(a.addressFromKey(Buffer.alloc(32, 8)), addr, 'another key, another address')
})

test('addresses print as the kernel prints them, and parse back', (t) => {
  const cases = ['2001:2b:1:2:3:4:5:6', 'ff15::1', '::1', '2001:2b::', 'fe80::1:0:0:2', '2001:db8:0:1:1:1:1:1', '1:0:0:2::3', '1::2:0:0:3']
  for (const s of cases) t.is(a.format(a.parse(s)), s)
  t.is(a.format(a.parse('2001:002B:0000:0000:0000:0000:0000:0001')), '2001:2b::1')
  t.is(a.format(a.addressFromKey(key)).slice(0, 8), '2001:2' + a.OGA_ID.toString(16) + ':')
  for (const bad of ['', 'hello', '1.2.3.4', '2001:2b::1%tun0', '2001:2b::1; rm -rf /', '1:2:3:4:5:6:7:8:9', null]) t.is(a.parse(bad), null, String(bad))
})

test('what is inside the prefix', (t) => {
  t.ok(a.inPrefix(a.parse('2001:20::1')))
  t.ok(a.inPrefix(a.parse('2001:2f:ffff::1')))
  t.absent(a.inPrefix(a.parse('2001:30::1')))
  t.absent(a.inPrefix(a.parse('2001:1f::1')))
  t.absent(a.inPrefix(a.parse('fd00::1')))
})

test('a group is ff15 then 112 bits of blake3(topic)', (t) => {
  const g = a.groupAddress('garden')
  t.is(g.subarray(0, 2).toString('hex'), 'ff15')
  t.alike(g.subarray(2), Buffer.from(blake3(Buffer.from('garden'))).subarray(0, 14))
  t.ok(a.isGroup(g))
  t.absent(a.isGroup(a.parse('ff02::16')))
  t.absent(a.isGroup(a.addressFromKey(key)))
  t.unlike(a.groupAddress('orchard'), g)
})

test('the topics for finding an address and for a group differ and are 32 bytes', (t) => {
  const addr = a.addressFromKey(key)
  t.is(a.locateTopic(addr).length, 32)
  t.is(a.groupTopic(a.groupAddress('garden')).length, 32)
  t.unlike(a.locateTopic(addr), a.groupTopic(addr))
  t.alike(a.locateTopic(addr), Buffer.from(blake3(Buffer.concat([Buffer.from(a.LOCATE_CONTEXT), addr]))))
})
