#!/usr/bin/env node
'use strict'
// The daemon. `spoon` (../../bin/spoon.js) starts it, as root: it opens a tunnel.
//
//   SPOON_CORE_HOME (~/.spoon-core)   holds the key, and so this machine's address
//   SPOON_CORE_PORT (7300)            the API, on 127.0.0.1
//   SPOON_CORE_HELPER (7100)          where the page helper listens, for http://[2001:20::1]/
//   SPOON_CORE_OPEN=tcp:8080,udp:42   ports opened at start
//   SPOON_CORE_STDIN=1                end when standard input does: with whoever started it
//   SPOON_CORE_TUNNEL=fake            no tunnel, and no root: for trying the API
// and SPOON_CORE_FILTER, SPOON_CORE_GROUP_IDLE_MS (lib/limits.js).
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')
const Hyperswarm = require('hyperswarm')
const z32 = require('z32')
const a = require('../lib/address')
const { Contexts } = require('../lib/contexts')
const { loadKeyPair } = require('../lib/key')
const { openTunnel } = require('../lib/tunnel')
const { HERE, openHere } = require('../lib/here')
const { createControl } = require('../lib/control')
const { systemRead } = require('../lib/listeners')
const limits = require('../lib/limits').limits()

const env = process.env
const PORT = Number(env.SPOON_CORE_PORT || 7300)
const FAKE = env.SPOON_CORE_TUNNEL === 'fake'
const log = (text) => console.log(text)

async function main () {
  const keyPair = loadKeyPair(env.SPOON_CORE_HOME || path.join(os.homedir(), '.spoon-core'))
  const address = a.format(a.addressFromKey(keyPair.publicKey))
  const tunnel = FAKE ? fakeTunnel() : await openTunnel(address, limits.MTU, log)
  tunnel.on('error', (err) => log('tunnel: ' + err.message))
  // Core keeps its own, smaller, table of peers; the swarm's bound only has to be
  // loose enough that it never stops a lookup from dialling.
  const swarm = new Hyperswarm({ keyPair, maxPeers: limits.MAX_PEERS * 2 })
  // A label's swarm uses the main swarm's DHT node. Hyperswarm's destroy() ends
  // its DHT too, so a label's swarm is given one whose destroy() does nothing.
  const shared = new Proxy(swarm.dht, { get: (dht, name) => name === 'destroy' ? async () => {} : Reflect.get(dht, name) })
  const makeSwarm = (kp) => new Hyperswarm({ keyPair: kp, dht: shared, maxPeers: limits.MAX_PEERS * 2 })
  const core = new Contexts({ keyPair, swarm, makeSwarm, tunnel, limits, log, readListeners: systemRead })
  for (const spec of (env.SPOON_CORE_OPEN || '').split(',').filter(Boolean)) core.open(...spec.split(':'))
  core.start()

  // The page helper, at the address that is the same on every machine (lib/here.js).
  let here = null
  if (!FAKE) {
    try { tunnel.add(HERE); here = openHere({ helper: Number(env.SPOON_CORE_HELPER || 7100), log }) } catch (err) { log('here: no ' + HERE + ' (' + err.message + ')') }
  }

  const server = createControl({ core })
  let stopping = false
  async function stop (code) {
    if (stopping) return
    stopping = true
    setTimeout(() => process.exit(code), 5000).unref() // the DHT can be slow to say goodbye
    server.close()
    server.closeAllConnections()
    if (here) here.close()
    core.stop()
    await tunnel.close().catch((err) => log('tunnel: ' + err.message))
    await swarm.destroy().catch((err) => log('swarm: ' + err.message))
    process.exit(code)
  }
  server.on('error', (err) => { log('control: ' + err.message); stop(1) })
  server.listen(PORT, '127.0.0.1', () => {
    log('address: ' + address)
    log('key: ' + z32.encode(keyPair.publicKey))
    log('tunnel: ' + tunnel.name)
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(0))
  if (env.SPOON_CORE_STDIN) process.stdin.on('end', () => stop(0)).on('error', () => stop(0)).resume()
}

// Carries nothing.
function fakeTunnel () {
  return Object.assign(new EventEmitter(), { name: 'fake0', send: () => true, add () {}, remove () {}, close: async () => {} })
}

main().catch((err) => { console.error(err.message); process.exit(1) })
