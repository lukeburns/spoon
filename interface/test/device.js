'use strict'
// A real device, so root: sudo node test/device.js. Made-up addresses (fd5d::/16).
const assert = require('assert')
const dgram = require('dgram')
const os = require('os')
const { open } = require('..')

const ME = 'fd5d::1'; const OTHER = 'fd5d::9'; const THIRD = 'fd5d::2'
const until = async (fn, what) => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise((resolve) => setTimeout(resolve, 10)) } throw new Error('timed out: ' + what) }
const addresses = (name) => (os.networkInterfaces()[name] || []).map((a) => a.address)
const swap = (p) => { // a UDP packet turned round: the checksum stays right
  const q = Buffer.from(p); p.copy(q, 8, 24, 40); p.copy(q, 24, 8, 24); p.copy(q, 40, 42, 44); p.copy(q, 42, 40, 42); return q
}

async function once () {
  const tunnel = await open({ address: ME, mtu: 1280 })
  tunnel.on('error', (err) => { throw err })
  tunnel.route('fd5d::/16'); tunnel.route('ff15:5d::/32')
  assert(addresses(tunnel.name).includes(ME), 'it has its address')
  const sources = []
  tunnel.on('packet', (p) => { if (p[6] === 17 && p[24] === 0xfd) { sources.push(p.subarray(8, 24).toString('hex')); tunnel.send(swap(p)) } })

  const s = dgram.createSocket('udp6'); const got = []
  s.on('message', (m, from) => got.push(m + ' ' + from.address))
  await new Promise((resolve) => s.bind(0, resolve))
  tunnel.add(THIRD)
  for (let i = 0; i < 200; i++) s.send('hello' + i, 5000, OTHER)
  await until(() => got.length === 200, 'all 200 packets there and back, ' + got.length)
  assert.equal(got[7].split(' ')[1], OTHER)
  assert(sources.every((x) => x.endsWith('0001')), 'all left from the first address')
  assert(addresses(tunnel.name).includes(THIRD)); tunnel.remove(THIRD)
  assert(!addresses(tunnel.name).includes(THIRD), 'taken away')
  s.close()
  const name = tunnel.name
  await tunnel.close(); await tunnel.close()
  assert.equal(tunnel.send(Buffer.alloc(40, 0x60)), false, 'closed takes nothing')
  assert(!os.networkInterfaces()[name], 'the device is gone once close() is done')
  return name
}

(async () => {
  for (let i = 0; i < 5; i++) console.log('ok', await once()) // at once again: nothing is left in the way
  await assert.rejects(open({ address: 'nonsense' }), /nonsense/)
  console.log('ALL WELL')
})().catch((err) => { console.error(err); process.exit(1) })
