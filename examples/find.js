#!/usr/bin/env node
'use strict'
// Find others by a word, with nothing but UDP multicast.
//
//   node find.js <topic> [name] [port]
//
// Joins the group for <topic> on spoon's tunnel, says {topic, name, port} every
// few seconds, and prints each peer it hears. Each line typed is said to the group
// as {topic, name, text}, and each line heard is printed. pages/find/ speaks
// the same, from a web page. Run it with the same topic on two
// machines that run spoon and they find each other; nothing else is set up.
// It uses only Node's dgram: spoon notices the join and does the rest. The one
// thing borrowed is the rule that turns a topic into a group address:
// ff15 + the first 112 bits of blake3(topic).
const dgram = require('dgram')
const os = require('os')
const { groupAddress, format, parse, inPrefix } = require('../core/lib/address')

const FIND_PORT = 47474 // where find.js talks; any port all the finders agree on
const EVERY_MS = 2000
const MAX_SEEN = 256 // peers remembered, so that a flood of names cannot grow it

// Anyone in the group chooses what is printed: no control characters (they could
// rewrite the terminal), and not much of it.
const clean = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 64)

// -> true the first time an id is seen; past MAX_SEEN the oldest is forgotten.
function first (seen, id) {
  if (seen.has(id)) return false
  seen.add(id)
  if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value)
  return true
}

if (require.main === module) main()
module.exports = { clean, first, MAX_SEEN }

function main () {
  const [topic, name = os.hostname(), port = '0'] = process.argv.slice(2)
  if (!topic) { console.error('usage: node find.js <topic> [name] [port]'); process.exit(2) }

  // The tunnel is the interface that carries an address in spoon's prefix.
  const tunnel = Object.entries(os.networkInterfaces())
    .find(([, addrs]) => addrs.some((x) => x.family === 'IPv6' && parse(x.address) && inPrefix(parse(x.address))))
  if (!tunnel) { console.error('no spoon tunnel here: is spoon running?'); process.exit(1) }
  const scope = '::%' + tunnel[0]
  const group = format(groupAddress(topic))

  const seen = new Set()
  const socket = dgram.createSocket({ type: 'udp6', reuseAddr: true })
  socket.on('message', (data, from) => {
    let peer
    try { peer = JSON.parse(data) } catch { return }
    if (!peer || typeof peer !== 'object') return
    const id = from.address + ' ' + peer.name
    // (The topic is said and checked because Linux hands a socket the datagrams of
    // every group joined on the interface: a second find.js on this machine, in
    // another group, would otherwise be heard here.)
    if (peer.topic !== topic || peer.name === name) return
    if (first(seen, id)) {
      const at = Number.isInteger(peer.port) && peer.port > 0 && peer.port < 65536 ? ' port ' + peer.port : ''
      console.log('found ' + clean(peer.name) + ' at ' + from.address.split('%')[0] + at)
    }
    if (typeof peer.text === 'string') console.log(clean(peer.name) + ': ' + clean(peer.text))
  })
  socket.bind(FIND_PORT, () => {
    socket.addMembership(group, scope)
    socket.setMulticastInterface(scope)
    console.log('in ' + group + ' on ' + tunnel[0] + ' as ' + name)
    const say = () => socket.send(JSON.stringify({ topic, name, port: Number(port) }), FIND_PORT, group, () => {})
    say()
    setInterval(say, EVERY_MS)
    require('readline').createInterface({ input: process.stdin }).on('line', (text) => {
      if (text) socket.send(JSON.stringify({ topic, name, text }), FIND_PORT, group, () => {})
    })
  })
}
