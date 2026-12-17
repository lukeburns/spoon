'use strict'
// The system commands that set a tunnel up, as lists, so that they can be read and
// tested without root. There is no undoing of routes: they go with the device.
//
// The first address is the machine's own, the one traffic leaves from. Every other is
// added with a preferred lifetime of nothing: answered on, but never picked as the
// source of a new packet. Otherwise the system takes whichever shares the longest
// prefix with the destination, and a peer cannot reply to a source it does not know.
//
// macOS: not `ifconfig ... deprecated`. On macOS 26 that left the address without the
// flag, and still picked as a source. With `pltime 0` the first is always chosen.

const darwin = {
  up: (dev, address, mtu) => [
    ['ifconfig', dev, 'mtu', String(mtu), 'up'],
    ['ifconfig', dev, 'inet6', address, 'prefixlen', '128']
  ],
  add: (dev, address) => ['ifconfig', dev, 'inet6', address, 'prefixlen', '128', 'alias', 'pltime', '0'],
  remove: (dev, address) => ['ifconfig', dev, 'inet6', address, '-alias'],
  route: (dev, prefix) => ['route', 'add', '-inet6', prefix, '-interface', dev]
}

const linux = {
  up: (dev, address, mtu) => [
    ['ip', 'link', 'set', dev, 'mtu', String(mtu)],
    ['ip', '-6', 'addr', 'add', address + '/128', 'dev', dev],
    ['ip', 'link', 'set', dev, 'up']
  ],
  add: (dev, address) => ['ip', '-6', 'addr', 'add', address + '/128', 'dev', dev, 'preferred_lft', '0', 'nodad'],
  remove: (dev, address) => ['ip', '-6', 'addr', 'del', address + '/128', 'dev', dev],
  // Linux keeps a multicast route per device in its "local" table, looked at before any
  // other. Ours has to be there too, and more specific, to win.
  route: (dev, prefix) => ['ip', '-6', 'route', 'add', prefix, 'dev', dev, ...(/^ff/i.test(prefix) ? ['table', 'local'] : [])]
}

module.exports = { darwin, linux }
