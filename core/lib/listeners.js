'use strict'
// Which programs listen at exactly one of this machine's addresses: a TCP listener,
// or a UDP socket bound there and not connected. A program that listens on the
// wildcard (::) never chose this network, and is not counted. Read from the system
// only when asked (a packet arrived for a port nothing else admits, or the state was
// asked for), one read at a time and no more often than LISTENERS_EVERY_MS, so that
// whoever sends cannot make it read, or start processes, faster than that.
//
// Entries read '<address> <proto> <port>', as filter.js keeps its open ports.
const os = require('os')
const fs = require('fs/promises')
const { execFile } = require('child_process')
const a = require('./address')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))

// Linux: /proc/net/tcp6 and udp6. An address is four 32-bit words, each printed in
// the machine's byte order. A TCP listener is state 0A; an unconnected UDP socket
// has no remote address.
function fromProc (text, proto, order = os.endianness()) {
  const out = []
  for (const line of text.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/)
    if (f.length < 4) continue
    const [local, port] = f[1].split(':')
    if (proto === 'tcp' ? f[3] !== '0A' : !/^0+:0000$/.test(f[2])) continue
    const b = Buffer.from(local, 'hex')
    if (b.length !== 16) continue
    if (order === 'LE') for (let i = 0; i < 16; i += 4) b.writeUInt32BE(b.readUInt32LE(i), i)
    const address = a.format(b)
    if (address === '::' || address.startsWith('::ffff:')) continue
    out.push(address + ' ' + proto + ' ' + parseInt(port, 16))
  }
  return out
}

// macOS: netstat -anlW -f inet6 (no root, a few milliseconds). Local and remote are
// address.port; '*' is the wildcard. A connected UDP socket shows its remote.
function fromNetstat (text) {
  const out = []
  for (const line of text.split('\n')) {
    const m = /^(tcp|udp)(?:6|46|4)?\s+\d+\s+\d+\s+(\S+)\s+(\S+)\s*(\S*)/.exec(line)
    if (!m) continue
    const [, proto, local, remote, st] = m
    if (proto === 'tcp' ? st !== 'LISTEN' : remote !== '*.*') continue
    const dot = local.lastIndexOf('.')
    const bytes = a.parse(local.slice(0, dot).split('%')[0])
    if (!bytes || a.format(bytes) === '::') continue
    out.push(a.format(bytes) + ' ' + proto + ' ' + Number(local.slice(dot + 1)))
  }
  return out
}

function execText (cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 5000, maxBuffer: 16 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout))))
}

// -> a Set of entries, from this system.
async function systemRead () {
  if (process.platform === 'linux') {
    const [tcp, udp] = await Promise.all(['tcp6', 'udp6'].map((f) => fs.readFile('/proc/net/' + f, 'utf8')))
    return new Set([...fromProc(tcp, 'tcp'), ...fromProc(udp, 'udp')])
  }
  return new Set(fromNetstat(await execText('netstat', ['-anlW', '-f', 'inet6'])))
}

class Listeners {
  constructor ({ limits, now = Date.now, read = systemRead, log = () => {} }) {
    this.limits = limits
    this.now = now
    this.read = read
    this.log = log
    this.seen = new Set()
    this.at = -Infinity // when the read that gave `seen` began
    this.began = -Infinity // when the last read began
    this.reading = null
    this.queued = null
    this.reads = 0
    this.held = new Map() // peer address -> packets waiting for a look
    this.heldAll = 0
  }

  // -> whether one more packet of this peer may wait
  hold (peer) {
    const n = this.held.get(peer) || 0
    if (this.heldAll >= this.limits.LISTENERS_HELD || n >= this.limits.LISTENERS_HELD_PER_PEER) return false
    this.held.set(peer, n + 1)
    this.heldAll++
    return true
  }

  unhold (peer) {
    const n = this.held.get(peer) - 1
    if (n > 0) this.held.set(peer, n)
    else this.held.delete(peer)
    this.heldAll--
  }

  // For a packet that arrived at `since`: true if one of `keys` listens, false if
  // none does, null if that cannot be said without looking again. A listener seen
  // lately is believed; "nobody" only from a look begun after the packet arrived,
  // so a program that has just started listening is not refused.
  knows (keys, since) {
    const yes = keys.some((k) => this.seen.has(k))
    if (yes && this.now() - this.at < this.limits.LISTENERS_FRESH_MS) return true
    return this.at >= since ? yes : null
  }

  // -> a promise that a look begun at or after `since` has ended.
  look (since = this.now()) {
    if (this.at >= since) return Promise.resolve()
    if (this.queued) return this.queued // it has not begun yet, so it begins after `since`
    const after = this.reading || Promise.resolve()
    this.queued = after
      .then(() => wait(this.began + this.limits.LISTENERS_EVERY_MS - this.now()))
      .then(() => { this.queued = null; return this._read() })
    return this.queued
  }

  _read () {
    const began = this.now()
    this.began = began
    this.reads++
    const done = (seen) => { if (began >= this.at) { this.seen = seen; this.at = began } }
    this.reading = this.read().then(done, (err) => { this.log('listeners: ' + err.message); done(new Set()) })
      .finally(() => { this.reading = null })
    return this.reading
  }

  // Those at one address, for the state: [{ proto, port }].
  listening (address) {
    return [...this.seen].map((k) => k.split(' ')).filter(([x]) => x === address).map(([, proto, port]) => ({ proto, port: Number(port) }))
  }

  state () { return { reads: this.reads } }
}

module.exports = { Listeners, fromProc, fromNetstat, systemRead }
