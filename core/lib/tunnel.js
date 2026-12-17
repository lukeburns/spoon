'use strict'
// The one tunnel: this machine's address, the route for every other machine's, and the
// route for groups. The device, its addresses and its routes go when the process does.
const { open } = require('spoon-interface')
const a = require('./address')

async function openTunnel (address, mtu, log = () => {}) {
  const tunnel = await open({ address, mtu })
  try {
    tunnel.route(a.PREFIX)
  } catch (err) {
    await tunnel.close()
    throw err
  }
  try {
    tunnel.route(a.GROUP_PREFIX)
  } catch (err) {
    log('groups: no route for ' + a.GROUP_PREFIX + ' (' + err.message + '); programs must name the tunnel when they join')
  }
  return tunnel
}

module.exports = { openTunnel }
