// Find others by a word, with nothing but the standard Direct Sockets UDPSocket.
// It speaks find.js's language: JSON datagrams {topic, name, port} said every two
// seconds to the word's group, port 47474, and {topic, name, text} for a line.
const PORT = 47474
const EVERY_MS = 2000
const $ = (id) => document.getElementById(id)
const enc = new TextEncoder()
const dec = new TextDecoder()

let room = null // { word, group, name, socket, writer, me, timer }
const others = new Map() // address -> { name, heard }

function show (error) {
  $('error').textContent = error ? describe(error) : ''
}

// What went wrong, in words, whatever the error looks like.
function describe (e) {
  const text = String((e && e.message) || e)
  if (typeof UDPSocket === 'undefined') return 'This page has no sockets: is spoon running on this computer?'
  if (/WebSocket|1006|ECONNREFUSED.*helper|connect/i.test(text) && !/daemon/.test(text)) return 'The local helper is not answering (' + text + '). Is spoon running?'
  return text
}

const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '').slice(0, 200)

function render () {
  const list = $('others')
  list.replaceChildren()
  if (others.size === 0) list.innerHTML = '<li class="muted">nobody yet</li>'
  for (const [address, o] of others) {
    const li = document.createElement('li')
    li.textContent = o.name + ' '
    const at = document.createElement('span')
    at.className = 'addr muted'
    at.textContent = address
    li.append(at)
    list.append(li)
  }
}

function logLine (who, text) {
  const p = document.createElement('p')
  const b = document.createElement('b')
  b.textContent = who + ': '
  p.append(b, text)
  $('log').prepend(p)
}

async function leave () {
  if (!room) return
  const r = room
  room = null
  clearInterval(r.timer)
  others.clear(); render()
  $('say').hidden = true
  $('group').textContent = ''
  // The spec's way: with both streams done the socket closes. (close() alone refuses
  // while they are locked, as they are here; an older polyfill needs it, so it is called too.)
  r.reader.cancel().catch(() => {})
  r.writer.abort().catch(() => {})
  r.socket.close().catch(() => {})
  try { await r.socket.closed } catch {}
}

async function join (word, name) {
  await leave()
  show(null)
  const group = groupAddress(word)
  // A bound socket. '::' means "this page's own address": the helper puts it in.
  const socket = new UDPSocket({ localAddress: '::', localPort: PORT, multicastAllowAddressSharing: true })
  const { readable, writable, localAddress, multicastController } = await socket.opened
  await multicastController.joinGroup(group)
  const writer = writable.getWriter()
  const reader = readable.getReader()
  room = { word, group, name, socket, writer, reader, me: localAddress }
  $('me').textContent = localAddress
  $('me').classList.remove('muted')
  $('group').textContent = 'In ' + group + ' (the word "' + word + '"), port ' + PORT + ', as ' + name
  $('say').hidden = false
  const say = (fields) => writer.write({ data: enc.encode(JSON.stringify({ topic: word, name, ...fields })), remoteAddress: group, remotePort: PORT })
  room.say = say
  const hello = () => say({ port: PORT }).catch(show)
  hello()
  room.timer = setInterval(hello, EVERY_MS)
  read(reader, room)
}

async function read (reader, r) {
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done || room !== r) break
      let m
      try { m = JSON.parse(dec.decode(value.data)) } catch { continue }
      // (Another word's datagrams can reach a socket on the same port: check the topic.)
      if (!m || m.topic !== r.word || value.remoteAddress === r.me) continue
      const name = clean(m.name || '?')
      const known = others.get(value.remoteAddress)
      others.set(value.remoteAddress, { name, heard: Date.now() })
      if (!known || known.name !== name) render()
      if (typeof m.text === 'string') logLine(name, clean(m.text))
    }
  } catch (e) {
    if (room === r) show(e)
  }
}

$('join').addEventListener('submit', (ev) => {
  ev.preventDefault()
  const word = $('word').value.trim()
  const name = $('name').value.trim() || 'a page at ' + location.host
  location.hash = new URLSearchParams({ word, name })
  join(word, name).catch((e) => { show(e); leave() })
})

// A refresh closes the page's socket. The word and name are kept in the URL, so
// the page goes back in by itself.
const kept = new URLSearchParams(location.hash.slice(1))
if (kept.get('word')) {
  $('word').value = kept.get('word')
  $('name').value = kept.get('name') || ''
  $('join').requestSubmit()
}

$('say').addEventListener('submit', (ev) => {
  ev.preventDefault()
  const text = $('line').value
  if (!room || !text) return
  room.say({ text }).then(() => { logLine(room.name + ' (you)', text); $('line').value = '' }, show)
})

// Forget whoever has not said hello for a while.
setInterval(() => {
  let gone = false
  for (const [address, o] of others) if (Date.now() - o.heard > 4 * EVERY_MS) { others.delete(address); gone = true }
  if (gone) render()
}, EVERY_MS)
