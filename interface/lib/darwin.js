'use strict'
// macOS: a utun, opened through a control socket of the kernel's.
const fs = require('fs')
const koffi = require('koffi')
const { createFdReader } = require('./fd-reader')
const { frame, unframe } = require('./frame')
const commands = require('./commands').darwin

const libc = koffi.load('libSystem.B.dylib')
const socketFn = libc.func('int socket(int domain, int type, int protocol)')
const connectFn = libc.func('int connect(int sockfd, void *addr, unsigned int addrlen)')
const ioctlFn = libc.func('int ioctl(int fd, unsigned long request, ...)')
const getsockoptFn = libc.func(
  'int getsockopt(int sockfd, int level, int optname, void *optval, void *optlen)'
)

const PF_SYSTEM = 32
const SOCK_DGRAM = 2
const SYSPROTO_CONTROL = 2
const AF_SYS_CONTROL = 2
const CTLIOCGINFO = 0xc0644e03
const UTUN_OPT_IFNAME = 2
const UTUN_CONTROL_NAME = 'com.apple.net.utun_control'
const CTL_INFO_SIZE = 100
const SOCKADDR_CTL_SIZE = 32

function openUtun () {
  const fd = socketFn(PF_SYSTEM, SOCK_DGRAM, SYSPROTO_CONTROL)
  if (fd < 0) throw new Error('utun: PF_SYSTEM socket failed')

  const ctlInfo = Buffer.alloc(CTL_INFO_SIZE)
  ctlInfo.write(UTUN_CONTROL_NAME, 4)
  const ir = ioctlFn(fd, CTLIOCGINFO, 'void *', ctlInfo)
  if (ir < 0) {
    fs.closeSync(fd)
    throw new Error('utun: CTLIOCGINFO failed')
  }
  const ctlId = ctlInfo.readUInt32LE(0)

  const addr = Buffer.alloc(SOCKADDR_CTL_SIZE)
  addr[0] = SOCKADDR_CTL_SIZE
  addr[1] = PF_SYSTEM
  addr.writeUInt16LE(AF_SYS_CONTROL, 2)
  addr.writeUInt32LE(ctlId, 4)
  addr.writeUInt32LE(0, 8)

  const cr = connectFn(fd, addr, SOCKADDR_CTL_SIZE)
  if (cr < 0) {
    fs.closeSync(fd)
    throw new Error('utun: connect failed')
  }

  const nameBuf = Buffer.alloc(16)
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32LE(16, 0)
  getsockoptFn(fd, SYSPROTO_CONTROL, UTUN_OPT_IFNAME, nameBuf, lenBuf)
  let end = nameBuf.indexOf(0)
  if (end < 0 || end > 16) end = 16
  const ifName = nameBuf.toString('utf8', 0, end)

  return { fd, ifName }
}

// The device over a descriptor (a test gives it a fifo). One write is one packet; one
// the system does not take is lost, as packets are.
const over = (fd) => ({
  reader: createFdReader(fd),
  unframe,
  write: (buf) => { const b = frame(buf); try { return fs.writeSync(fd, b) === b.length } catch { return false } }
})

function openDevice () {
  const { fd, ifName } = openUtun()
  return { name: ifName, ...over(fd) }
}

module.exports = { openDevice, over, commands }
