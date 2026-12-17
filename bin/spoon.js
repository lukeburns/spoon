#!/usr/bin/env node
'use strict'
// spoon                           start, and show what is going on. Quitting ends it.
// spoon start                     start, and only print the log (Ctrl-C ends it)
// spoon address                   this computer's address
// spoon ping <address or key>     is it there?
// spoon open|close [tcp|udp] <port>
// spoon join|leave <word>         the group for a word
// spoon state                     everything it knows, as JSON
//
// It runs two programs. The network (core/) makes a tunnel, so it needs root: sudo asks
// for your password. The page helper (sockets/) gives web pages their sockets, and is
// never root. SPOON_PORT (7300) and SPOON_HELPER_PORT (7100) are where they answer, on
// this computer only; SPOON_HOME (~/.spoon-core) keeps the key your address is made from.
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { spawn, spawnSync } = require('child_process')
const { view, portOf, HELLO } = require('../lib/view')

const ROOT = path.join(__dirname, '..')
const PORT = Number(process.env.SPOON_PORT || 7300)
const HELPER_PORT = Number(process.env.SPOON_HELPER_PORT || 7100)
const HOME = process.env.SPOON_HOME || path.join(os.homedir(), '.spoon-core')
const FAKE = process.env.SPOON_CORE_TUNNEL === 'fake' // no tunnel and no root, for the tests
const HELPER = path.join(ROOT, 'sockets/bundle/helper.mjs')

function call (method, route, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: route, timeout: 30e3 }, (res) => {
      let text = ''
      res.on('data', (d) => { text += d }).on('end', () => {
        let json
        try { json = JSON.parse(text) } catch { return reject(new Error('something else answers on port ' + PORT)) }
        res.statusCode === 200 ? resolve(json) : reject(new Error(json.error || 'it answered ' + res.statusCode))
      })
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => reject(new Error('spoon is not running here')))
    req.end(body && JSON.stringify(body))
  })
}
const state = () => call('GET', '/api/state')
const pinged = (r) => r.ok ? r.address + ' answered in ' + r.ms + ' ms' : r.address + ' did not answer'

// ---- the two programs

// Whoever ran sudo, if anyone did: the helper is never root.
function person () {
  if (!process.getuid || process.getuid() !== 0) return {}
  const uid = Number(process.env.SUDO_UID); const gid = Number(process.env.SUDO_GID)
  return uid > 0 && gid >= 0 ? { uid, gid } : null
}

/** Starts both. say(line): what they print. ended(code): once, when both are gone. -> { end, ready } */
function run (say, ended) {
  const user = person()
  if (!user) throw new Error('run it as yourself, not as root: it asks for your password when it needs to')
  if (!fs.existsSync(HELPER)) throw new Error('not built yet: run npm install here first')
  const env = { SPOON_CORE_HOME: HOME, SPOON_CORE_PORT: PORT, SPOON_CORE_HELPER: HELPER_PORT, SPOON_CORE_STDIN: 1 }
  for (const k of Object.keys(process.env)) if (k.startsWith('SPOON_CORE_') && !(k in env)) env[k] = process.env[k]
  const daemon = [process.execPath, path.join(ROOT, 'core/bin/spoon-core.js')]
  const pairs = Object.entries(env).map(([k, v]) => k + '=' + v)
  const [cmd, ...args] = FAKE || process.getuid() === 0 ? ['/usr/bin/env', ...pairs, ...daemon] : ['sudo', '/usr/bin/env', ...pairs, ...daemon]
  const lines = (child) => { for (const s of [child.stdout, child.stderr]) require('readline').createInterface({ input: s }).on('line', say) }

  let helper = null; let ending = false; let code = 0; let starts = []
  const over = () => { if (!core && !helper) ended(code) }
  // It ends when this end of its pipe closes, however this program ends: no root needed to stop it.
  let core = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  core.stdin.on('error', () => {})
  lines(core)
  core.on('error', (err) => { say(err.message); core = null; code = 1; end() })
  core.on('exit', (c) => { core = null; if (!ending) { say('the network ended'); code = c || 1 } end() })

  function startHelper () {
    starts = starts.filter((t) => Date.now() - t < 60e3)
    if (starts.length === 5) return say('the page helper ended 5 times in a minute: pages have no sockets until you start spoon again')
    starts.push(Date.now())
    helper = spawn(process.execPath, [HELPER, '--core', 'http://127.0.0.1:' + PORT, '--port', String(HELPER_PORT), '--pages', path.join(ROOT, 'examples/pages'), '--with-stdin'], { stdio: ['pipe', 'pipe', 'pipe'], ...user })
    lines(helper)
    helper.on('exit', () => {
      helper = null
      if (ending) return over()
      say('the page helper ended; starting it again')
      setTimeout(() => { if (!ending) startHelper() }, 1000)
    })
  }
  function end () {
    if (!ending) {
      ending = true
      if (core) core.stdin.end()
      if (helper) helper.kill('SIGTERM')
      setTimeout(() => ended(code), 8e3).unref()
    }
    over()
  }
  // As long as it takes: someone may be typing a password.
  const ready = (async () => {
    while (core && !ending) {
      if (await state().then(() => true, () => false)) { if (!ending) startHelper(); return }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })()
  return { end, ready }
}

const signals = (end) => { for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, end) }

// ---- the live view

function copy (text) {
  if (process.platform === 'darwin' && spawnSync('pbcopy', { input: text }).status === 0) return
  process.stdout.write('\x1b]52;c;' + Buffer.from(text).toString('base64') + '\x07') // asks the terminal to
}

// In the browser. This program is not root, and neither is what it opens.
const browse = (url) => spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref()

function show ({ joined, quit }) {
  const { stdin, stdout } = process
  let s = null; let message = ''; let ask = null; let drawn = ''
  const draw = () => {
    const lines = view(s, { width: stdout.columns || 80, message, ask, joined, links: true }).slice(0, stdout.rows || 24)
    const text = '\x1b[H' + lines.map((l) => l + '\x1b[K').join('\r\n') + '\x1b[J'
    if (text !== drawn) stdout.write(drawn = text)
  }
  const look = async () => { s = await state().catch(() => null); draw() }
  const did = async (doing, f) => { message = doing; draw(); try { message = await f() } catch (err) { message = err.message } await look() }
  const port = (what, done) => (text) => {
    const p = portOf(text)
    did('', async () => { if (!p) throw new Error('a port is like 8080, or udp 4242'); await call('POST', '/api/' + what, p); return p.proto + ' ' + p.port + ' ' + done })
  }
  const questions = {
    o: { question: 'open to others, e.g. 8080 or udp 4242:', then: port('open', 'is open to anyone with your address') },
    x: { question: 'close:', then: port('close', 'is closed, unless a program listens there') },
    p: { question: 'address or key to ping:', then: (text) => did('pinging; the first time takes a few seconds', async () => pinged(await call('POST', '/api/ping', { address: text }))) }
  }
  stdout.write('\x1b[?1049h\x1b[?25l')
  process.on('exit', () => stdout.write('\x1b[?25h\x1b[?1049l'))
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.on('data', (typed) => {
    if (typed === '\x03') return quit()
    if (typed[0] === '\x1b') { ask = null; return draw() } // Esc, and the arrows, which do nothing
    if (!ask) {
      if (typed === 'q') return quit()
      if (typed === 'h') { browse(HELLO); message = 'opening ' + HELLO }
      if (typed === 'c' && s) { copy(s.address); message = 'copied ' + s.address }
      if (Object.hasOwn(questions, typed)) { message = ''; ask = { ...questions[typed], typed: '' } }
      return draw()
    }
    for (const ch of typed) { // more than one when pasted
      if (ch === '\r' || ch === '\n') { const { then, typed } = ask; ask = null; if (typed.trim()) then(typed.trim()); break }
      if (ch === '\x7f' || ch === '\b') ask.typed = ask.typed.slice(0, -1)
      else if (ch >= ' ' && ask.typed.length < 100) ask.typed += ch
    }
    draw()
  })
  stdout.on('resize', () => { drawn = ''; draw() })
  setInterval(look, 1000)
  look()
  return { say: (line) => { message = line; draw() }, goodbye: () => { stdin.setRawMode(false); stdin.pause(); message = 'stopping'; draw() } }
}

async function start (live) {
  if (await state().then(() => true, () => false)) {
    if (!live) throw new Error('already running here')
    return show({ joined: true, quit: () => process.exit(0) })
  }
  const log = []
  let screen = null
  const say = (line) => { log.push(line); if (log.length > 20) log.shift(); if (!live || !screen) console.log(line) }
  const both = run(say, (code) => {
    if (screen) { process.stdout.write('\x1b[?1049l'); if (code) console.error(log.join('\n')) }
    process.exit(code)
  })
  const quit = () => { if (screen) screen.goodbye(); both.end() }
  signals(quit)
  await both.ready
  if (live) screen = show({ joined: false, quit })
}

// ---- one question, one answer

const commands = {
  start: () => start(false),
  address: async () => console.log((await state()).address),
  state: async () => console.log(JSON.stringify(await state(), null, 2)),
  ping: async (address) => { const r = await call('POST', '/api/ping', { address }); console.log(pinged(r)); if (!r.ok) process.exitCode = 1 },
  join: async (...word) => { const name = word.join(' '); const s = await call('POST', '/api/join', { topic: name }); console.log(s.groups.find((g) => g.name === name).address) },
  leave: (...word) => call('POST', '/api/leave', { topic: word.join(' ') })
}
for (const what of ['open', 'close']) {
  commands[what] = (...words) => {
    const p = portOf(words.join(' '))
    if (!p) throw new Error('usage: spoon ' + what + ' [tcp|udp] <port>')
    return call('POST', '/api/' + what, p)
  }
}

async function main ([name, ...args]) {
  if (!name && process.stdout.isTTY && process.stdin.isTTY) return start(true)
  if (!name) return start(false)
  if (Object.hasOwn(commands, name)) return commands[name](...args)
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 9).map((l) => l.slice(3)).join('\n'))
  if (!/^(-h|--help|help)$/.test(name)) process.exitCode = 2
}
main(process.argv.slice(2)).catch((err) => { console.error('spoon: ' + err.message); process.exit(1) })
