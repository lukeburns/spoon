'use strict'
// The live view: what the network knows, as lines of text. Nothing here reads or asks;
// bin/spoon.js does that. Some of it (a site's name, an error) was written by others,
// so no control characters get through: they could rewrite the terminal.
const TAG = '<script src="http://[2001:20::1]/direct-sockets.js"></script>'
const HELLO = 'http://[2001:20::1]/'
const KEYS = 'h hello page   o open a port   x close one   p ping   c copy address   q quit'

const clean = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '')
const cut = (text, n) => text.length <= n ? text : text.slice(0, Math.max(0, n - 1)) + '…'
const ago = (s) => s < 60 ? s + ' s' : s < 3600 ? Math.floor(s / 60) + ' min' : Math.floor(s / 3600) + ' h'
const many = (n, what) => n + ' ' + what + (n === 1 ? '' : 's')
// The system hands out these for sending; nobody is told about them.
const passing = (p) => p.proto === 'udp' && p.port >= 49152

/** What can be reached at one address, opened by hand or because a program listens there. */
function ports (opened = [], listening = []) {
  const all = new Map()
  for (const p of listening) if (!passing(p)) all.set(p.proto + ' ' + p.port, 'a program is listening')
  for (const p of opened) all.set(p.proto + ' ' + p.port, 'opened')
  return [...all].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
}

// A web address -> itself as a browser has it, or null: nothing but http and https is linked.
function web (text) {
  try { const u = new URL(text); return /^https?:$/.test(u.protocol) && /^[\x21-\x7e]+$/.test(u.href) ? u.href : null } catch { return null }
}
// The terminal's own links (OSC 8), which take no room. Where it has none, plain text.
const link = (line, url) => line.replace(/http\S*/, (shown) => '\x1b]8;;' + url + '\x1b\\' + shown + '\x1b]8;;\x1b\\')

/** s: the daemon's state, or null. -> lines, none wider than `width`. */
function view (s, { width = 80, message = '', ask = null, joined = false, links = false } = {}) {
  const row = (name, text) => cut('  ' + name.padEnd(8) + text, width)
  const list = (name, items, none) => items.length ? items.map((x, i) => row(i ? '' : name, x)) : [row(name, none)]
  if (!s) return [cut('spoon · not answering', width), '', cut(message, width)]
  const peers = (s.peers || []).map((p) => clean(p.address).padEnd(40) + ago(p.connected))
  const sites = (s.contexts || []).flatMap((c) => {
    const open = {}
    for (const [p] of ports(c.open, c.listening)) { const [proto, n] = p.split(' '); open[proto] = (open[proto] || proto) + ' ' + n }
    return [cut(clean(c.origin || c.label), width - 10), '  ' + clean(c.address) + (c.peers && c.peers.length ? '  ' + many(c.peers.length, 'peer') : '') + Object.values(open).map((x) => '  ' + x).join('')]
  })
  const lines = [
    'spoon · on' + (joined ? ' (started elsewhere; quitting leaves it on)' : ''), '',
    row('you', clean(s.address)),
    row('hello', HELLO),
    row('pages', TAG), '',
    ...list('open', ports(s.filter && s.filter.open, s.filter && s.filter.listening).map(([p, why]) => p.padEnd(11) + why), 'nothing: others can ping you, no more'), '',
    ...list('peers', peers, 'nobody right now'), '',
    ...list('sites', sites, 'no page has an address right now'), '',
    '  ' + (ask ? ask.question + ' ' + clean(ask.typed) + '▏' : KEYS), '  ' + clean(message)
  ]
  // By the line each begins, since a long one is shown cut short.
  const urls = new Map([[lines[3], HELLO]])
  for (const c of s.contexts || []) {
    const shown = cut(clean(c.origin), width - 10); const url = web(c.origin)
    if (url) for (const l of lines) if (l.slice(10) === shown) urls.set(l, url)
  }
  return lines.map((l) => links && urls.has(l) ? link(cut(l, width), urls.get(l)) : cut(l, width))
}

/** 'tcp 8080', '8080' -> { proto, port }, or null. */
function portOf (text) {
  const m = /^(?:(tcp|udp)[ :]*)?(\d{1,5})$/i.exec(text.trim())
  const port = m && Number(m[2])
  return port >= 1 && port <= 65535 ? { proto: (m[1] || 'tcp').toLowerCase(), port } : null
}

module.exports = { view, portOf, clean, TAG, HELLO }
