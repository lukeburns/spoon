'use strict'
// One tunnel: a network device whose other end is this program. What the system routes
// to it comes out as 'packet'; what send() is given goes in, as if it had arrived.
// IPv6 only. Needs root (Linux: CAP_NET_ADMIN and /dev/net/tun).
//
//   const tunnel = await open({ address, mtu })
//   tunnel.on('packet', (buf) => ...)   one whole IP packet
//   tunnel.send(buf)                    false if it could not be taken
//   tunnel.route(prefix)                the system sends that prefix here
//   tunnel.add(address) / remove(address)
//   await tunnel.close()                the device, its addresses and routes are gone
//
// The device lives as long as its descriptor: if the process dies, all of it goes.
const { EventEmitter } = require('events')
const { execFileSync } = require('child_process')

const device = () => {
  if (process.platform === 'darwin') return require('./lib/darwin')
  if (process.platform === 'linux') return require('./lib/linux')
  throw new Error('spoon-interface: not made for ' + process.platform + ' yet (macOS and Linux are)')
}

// What went wrong is in the command's own words, not only its exit code.
const run = ([cmd, ...args]) => {
  try {
    execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  } catch (err) {
    throw new Error([cmd, ...args].join(' ') + ': ' + (String(err.stderr || '').trim() || err.message))
  }
}

async function open ({ address, mtu = 1500 }) {
  const { openDevice, commands } = device()
  const { name, reader, unframe, write } = openDevice()
  const tunnel = Object.assign(new EventEmitter(), {
    name,
    mtu,
    send: (buf) => !closing && buf.length > 0 && write(buf),
    route: (prefix) => run(commands.route(name, prefix)),
    add: (address) => run(commands.add(name, address)),
    remove: (address) => run(commands.remove(name, address)),
    close: () => {
      closing = closing || new Promise((resolve) => {
        reader.once('close', resolve)
        reader.destroy()
      })
      return closing
    }
  })
  let closing = null
  reader.on('data', (buf) => {
    const packet = unframe(buf)
    if (packet) tunnel.emit('packet', packet)
  })
  reader.on('error', (err) => { if (!closing) tunnel.emit('error', err) })
  try {
    for (const c of commands.up(name, address, mtu)) run(c)
  } catch (err) {
    await tunnel.close()
    throw err
  }
  return tunnel
}

module.exports = { open }
