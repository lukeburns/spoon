'use strict'
// Linux: a tun device, raw IP packets with nothing before them.
const fs = require('fs')
const koffi = require('koffi')
const { createFdReader } = require('./fd-reader')
const commands = require('./commands').linux

const libc = koffi.load('libc.so.6')
const ioctlFn = libc.func('int ioctl(int fd, unsigned long request, void *argp)')

const TUNSETIFF = 0x400454ca
const IFF_TUN = 0x0001
const IFF_NO_PI = 0x1000
const IFNAMSIZ = 16
const IFREQ_SIZE = 40

function openTun () {
  const fd = fs.openSync('/dev/net/tun', 'r+')

  const ifr = Buffer.alloc(IFREQ_SIZE)
  ifr.writeUInt16LE(IFF_TUN | IFF_NO_PI, IFNAMSIZ)

  const ret = ioctlFn(fd, TUNSETIFF, ifr)
  if (ret < 0) {
    fs.closeSync(fd)
    throw new Error('linux tun: ioctl TUNSETIFF failed (need /dev/net/tun)')
  }

  let end = ifr.indexOf(0)
  if (end < 0 || end > IFNAMSIZ) end = IFNAMSIZ
  const ifName = ifr.toString('utf8', 0, end)

  return { fd, ifName }
}

// The device over a descriptor (a test gives it a fifo). One write is one packet; one
// the system does not take is lost, as packets are.
const over = (fd) => ({
  reader: createFdReader(fd),
  unframe: (buf) => buf,
  write: (buf) => { try { return fs.writeSync(fd, buf) === buf.length } catch { return false } }
})

function openDevice () {
  const { fd, ifName } = openTun()
  return { name: ifName, ...over(fd) }
}

module.exports = { openDevice, over, commands }
