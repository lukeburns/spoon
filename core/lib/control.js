'use strict'
// The control interface: a JSON API, for this machine only.
const http = require('http')
const crypto = require('crypto')
const { execFile } = require('child_process')
const z32 = require('z32')
const a = require('./address')

const MAX_BODY = 4096
const isLoopback = (addr) => typeof addr === 'string' && (addr === '::1' || /^(::ffff:)?127\.\d+\.\d+\.\d+$/.test(addr))

// -> null, or why this request is refused. A request is answered only if it comes
// over loopback, under one of this machine's own names (so a site that points a
// name of its own at 127.0.0.1 gets nothing), and, when it changes something, not
// from another site's page.
function refusal ({ remote, host, method, origin, site, port }) {
  if (!isLoopback(remote)) return 'only this machine may ask'
  if (!['localhost:' + port, '127.0.0.1:' + port, '[::1]:' + port].includes(host)) return 'not a name of this machine'
  if (method === 'GET') return null
  if (origin !== undefined && origin !== 'http://' + host) return 'another site may not change anything'
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return 'another site may not change anything'
  return null
}

// What a person pasted -> an overlay address, or null. Accepts the address itself,
// or a public key (z32 or hex), which is turned into its address.
function target (text) {
  if (typeof text !== 'string') return null
  text = text.trim().toLowerCase()
  const bytes = a.parse(text)
  if (bytes) return a.inPrefix(bytes) ? a.format(bytes) : null
  let key = null
  if (/^[0-9a-f]{64}$/.test(text)) key = Buffer.from(text, 'hex')
  else if (text.length === 52) { try { key = z32.decode(text) } catch {} }
  return key && key.length === 32 ? a.format(a.addressFromKey(key)) : null
}

// One echo with the system's ping. The first packet to a new address waits for the
// lookup, so the time allowed is long.
function systemPing (address, timeoutMs) {
  const darwin = process.platform === 'darwin'
  const args = darwin ? ['-n', '-c', '1', address] : ['-6', '-n', '-c', '1', '-W', String(Math.ceil(timeoutMs / 1000)), address]
  return new Promise((resolve) => {
    execFile(darwin ? 'ping6' : 'ping', args, { timeout: timeoutMs + 1000 }, (err, stdout) => {
      const m = /time[=<]([\d.]+) ?ms/.exec(stdout || '')
      resolve(m ? { ok: true, ms: Number(m[1]) } : { ok: false })
    })
  })
}

function createControl ({ core, ping = systemPing }) {
  const state = () => core.state()
  const group = (body) => {
    if (typeof body.topic === 'string' && body.topic.trim()) return { address: a.format(a.groupAddress(body.topic.trim())), name: body.topic.trim() }
    if (typeof body.group === 'string') return { address: body.group.trim(), name: null }
    throw new Error('give a topic word or a group address')
  }
  let pinging = false // one at a time: each is a process, and anything here may ask
  // `session`: who holds what is opened, joined or made (see contexts.js); none is the API's.
  const by = (body) => (body.session === undefined ? undefined : String(body.session))
  const actions = {
    '/api/open': (body) => { core.open(body.proto, body.port, body.address, by(body)); return state() },
    '/api/close': (body) => { core.close(body.proto, body.port, body.address, by(body)); return state() },
    '/api/context': (body) => core.add(body.label, by(body), body.origin),
    '/api/context/release': (body) => { core.release(body.label, by(body)); return state() },
    '/api/context/remove': (body) => { core.remove(body.label); return state() },
    '/api/join': (body) => { const g = group(body); core.join(g.address, g.name, body.address, by(body)); return state() },
    '/api/leave': (body) => { const g = a.parse(group(body).address); if (g) core.leave(a.format(g), body.address, by(body)); return state() },
    '/api/ping': async (body) => {
      const address = target(body.address)
      if (!address) throw new Error('that is not an address or a key on this network')
      if (pinging) throw Object.assign(new Error('a ping is already under way'), { status: 429 })
      pinging = true
      try { return { address, ...(await ping(address, core.limits.PING_TIMEOUT_MS)) } } finally { pinging = false }
    }
  }

  return http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const why = refusal({
      remote: req.socket.remoteAddress,
      host: req.headers.host,
      method: req.method,
      origin: req.headers.origin,
      site: req.headers['sec-fetch-site'],
      port: req.socket.localPort
    })
    if (why) return send(403, { error: why })
    if (req.method === 'GET' && req.url === '/api/state') return Promise.resolve(core.fresh && core.fresh()).then(() => send(200, state())).catch((err) => send(500, { error: err.message }))
    // A session lives as long as this request: its first line names it, and when the
    // connection closes (the helper stopped, crashed or was killed: the kernel closes
    // its sockets) everything held under that name is let go.
    if (req.method === 'POST' && req.url === '/api/session') {
      const session = crypto.randomBytes(16).toString('hex')
      try { core.begin(session) } catch (err) { req.resume(); return send(err.status || 500, { error: err.message }) }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
      res.write(JSON.stringify({ session }) + '\n')
      res.on('close', () => core.end(session))
      return req.resume()
    }
    const action = req.method === 'POST' && actions[req.url]
    if (!action) return send(404, { error: 'no such thing' })
    let text = ''
    req.on('data', (d) => { if (text.length <= MAX_BODY) text += d })
    req.on('end', async () => {
      if (text.length > MAX_BODY) return send(413, { error: 'too much' })
      try {
        const body = JSON.parse(text || '{}')
        if (!body || typeof body !== 'object') throw new Error('expected a JSON object')
        send(200, await action(body))
      } catch (err) {
        send(err.status || 400, err.code ? { error: err.message, code: err.code } : { error: err.message })
      }
    })
  })
}

module.exports = { createControl, refusal, target, systemPing }
