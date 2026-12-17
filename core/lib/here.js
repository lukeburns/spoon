'use strict'
// The same address on every machine, meaning "the spoon here": 2001:20::1. A page loads
// the sockets from it (http://[2001:20::1]/direct-sockets.js) whatever machine it is
// opened on, with no DNS. It is in the overlay's prefix, so a machine without spoon has
// no use for it, and it can be nobody's: its OGA id, the fourth group's low 4 bits, is
// 0, which HIP reserves (RFC 7401 5.2.10), and ours is b.
//
// It is never announced, and nothing from a peer gets to it (core.js lets in only what
// is for a context's own address). Port 80 there is the page helper's: this process is
// root, which a low port needs, so it passes bytes on and reads none of them.
const net = require('net')

const HERE = '2001:20::1'
const MAX = 256 // connections at once

// -> a server, listening or about to. If it cannot, it says so, and the network goes on.
function openHere ({ host = HERE, port = 80, helper = 7100, log = () => {} }) {
  const open = new Set()
  const server = net.createServer({ allowHalfOpen: true }, (from) => {
    const to = net.connect({ host: '127.0.0.1', port: helper, allowHalfOpen: true })
    for (const [x, y] of [[from, to], [to, from]]) {
      open.add(x)
      x.on('error', () => {}).on('close', () => { open.delete(x); y.destroy() })
      x.pipe(y)
    }
  })
  server.maxConnections = MAX
  server.on('error', (err) => log('here: not at [' + host + ']:' + port + ' (' + (err.code || err.message) + ')'))
  server.listen({ host, port, exclusive: true }, () => log('here: http://[' + host + ']' + (port === 80 ? '' : ':' + port) + '/'))
  return { server, close: () => { server.close(); for (const s of open) s.destroy() } }
}

module.exports = { HERE, openHere }
