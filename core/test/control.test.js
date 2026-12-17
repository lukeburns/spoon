// Design item 8: the control API answers this machine only.
const test = require('brittle')
const http = require('http')
const z32 = require('z32')
const a = require('../lib/address')
const { createControl, refusal, target } = require('../lib/control')
const { make, keyOf, addrOf } = require('./fakes')

async function serve (t, ping = async () => ({ ok: true, ms: 1.5 })) {
  const x = make(t)
  const pinged = []
  const server = createControl({ core: x.core, ping: (addr) => { pinged.push(addr); return ping(addr) } })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.teardown(() => server.close())
  const port = server.address().port
  const call = (method, path, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { Host: '127.0.0.1:' + port, ...headers } }, (res) => {
      let text = ''
      res.on('data', (d) => { text += d })
      res.on('end', () => { let json = null; try { json = JSON.parse(text) } catch {} resolve({ status: res.statusCode, text, json, headers: res.headers }) })
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body))
  })
  return { ...x, call, port, pinged }
}

test('who is refused: anyone not on this machine, any other name, any other site', (t) => {
  const ok = (over) => refusal({ remote: '127.0.0.1', host: '127.0.0.1:7300', method: 'GET', port: 7300, ...over })
  t.is(ok({}), null)
  t.is(ok({ host: 'localhost:7300' }), null)
  t.is(ok({ host: '[::1]:7300', remote: '::1' }), null)
  t.is(ok({ remote: '::ffff:127.0.0.1' }), null)
  t.ok(ok({ remote: '2001:2b::5' }), 'an overlay address')
  t.ok(ok({ remote: '192.168.1.5' }))
  t.ok(ok({ remote: undefined }))
  t.ok(ok({ host: 'evil.example' }))
  t.ok(ok({ host: 'evil.example:7300' }))
  t.ok(ok({ host: 'localhost' }), 'without the port')
  t.ok(ok({ host: 'localhost:7301' }))
  t.ok(ok({ host: undefined }))
  t.is(ok({ method: 'POST' }), null, 'no Origin: not a browser')
  t.is(ok({ method: 'POST', origin: 'http://127.0.0.1:7300' }), null, 'our own page')
  t.is(ok({ method: 'POST', host: 'localhost:7300', origin: 'http://localhost:7300' }), null)
  t.ok(ok({ method: 'POST', origin: 'http://evil.example' }))
  t.ok(ok({ method: 'POST', origin: 'null' }))
  t.ok(ok({ method: 'POST', origin: 'http://localhost:7300' }), 'an origin that is not the name it was asked under')
  t.ok(ok({ method: 'POST', site: 'cross-site' }))
})

test('the state is served to this machine under its own names', async (t) => {
  const x = await serve(t)
  const s = await x.call('GET', '/api/state')
  t.is(s.status, 200)
  t.is(s.json.address, x.me)
  t.is(s.json.key, z32.encode(keyOf(1)))
  t.is((await x.call('GET', '/api/state', undefined, { Host: 'evil.example' })).status, 403)
  t.is((await x.call('GET', '/nothing')).status, 404)
})

test('opening and closing ports', async (t) => {
  const x = await serve(t)
  const opened = await x.call('POST', '/api/open', { proto: 'tcp', port: 8080 })
  t.is(opened.status, 200)
  t.alike(opened.json.filter.open, [{ proto: 'tcp', port: 8080 }], 'the answer is the new state')
  t.is((await x.call('POST', '/api/open', { proto: 'tcp', port: 99999 })).status, 400)
  t.ok((await x.call('POST', '/api/open', { proto: 'icmp', port: 1 })).json.error)
  t.is((await x.call('POST', '/api/open', 'not json')).status, 400)
  t.is((await x.call('POST', '/api/open', 'x'.repeat(10000))).status, 413)
  t.is((await x.call('GET', '/api/open')).status, 404, 'changes are not made by GET')
  const closed = await x.call('POST', '/api/close', { proto: 'tcp', port: 8080 })
  t.alike(closed.json.filter.open, [])
})

test('another site cannot change anything', async (t) => {
  const x = await serve(t)
  const r = await x.call('POST', '/api/open', { proto: 'tcp', port: 22 }, { Origin: 'http://evil.example' })
  t.is(r.status, 403)
  t.is((await x.call('POST', '/api/open', { proto: 'tcp', port: 22 }, { Host: 'evil.example:' + x.port })).status, 403)
  t.is((await x.call('POST', '/api/join', { topic: 'garden' }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  t.alike(x.core.state().filter.open, [])
  t.is(x.core.groups.size, 0)
})

test('joining a group by a topic word or by its address, and leaving', async (t) => {
  const x = await serve(t)
  const g = a.format(a.groupAddress('garden'))
  const joined = await x.call('POST', '/api/join', { topic: 'garden' })
  t.alike(joined.json.groups.map((s) => [s.address, s.name]), [[g, 'garden']])
  t.is((await x.call('POST', '/api/join', { group: 'ff15::5' })).json.groups.length, 2)
  t.is((await x.call('POST', '/api/join', { group: 'ff02::1' })).status, 400)
  t.is((await x.call('POST', '/api/join', {})).status, 400)
  t.is((await x.call('POST', '/api/leave', { topic: 'garden' })).json.groups.length, 1)
  t.is((await x.call('POST', '/api/leave', { group: 'ff15::5' })).json.groups.length, 0)
})

test('reach someone: by address or by key, in the overlay only', async (t) => {
  const x = await serve(t)
  const byAddress = await x.call('POST', '/api/ping', { address: addrOf(2) })
  t.alike(byAddress.json, { address: addrOf(2), ok: true, ms: 1.5 })
  const byKey = await x.call('POST', '/api/ping', { address: ' ' + z32.encode(keyOf(2)) + '\n' })
  t.is(byKey.json.address, addrOf(2), 'a key is turned into its address')
  t.is((await x.call('POST', '/api/ping', { address: keyOf(2).toString('hex') })).json.address, addrOf(2))
  t.alike(x.pinged, [addrOf(2), addrOf(2), addrOf(2)])
  for (const bad of ['2001:db8::1', '::1', '127.0.0.1', 'example.com', '-c 100 ::1', '', 5]) {
    t.is((await x.call('POST', '/api/ping', { address: bad })).status, 400, String(bad))
  }
  t.is(x.pinged.length, 3, 'nothing else was pinged')
  t.is(target('ff15::1'), null)
})

test('reach someone: one ping at a time; another meanwhile is told to wait', async (t) => {
  const waiting = []
  const x = await serve(t, () => new Promise((resolve) => waiting.push(resolve)))
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const first = x.call('POST', '/api/ping', { address: addrOf(2) })
  while (waiting.length === 0) await sleep(5)
  t.is((await x.call('POST', '/api/ping', { address: 'nonsense' })).status, 400, 'a bad address is still a bad address')
  const second = await Promise.race([x.call('POST', '/api/ping', { address: addrOf(3) }), sleep(300).then(() => ({ status: 'still waiting' }))])
  t.is(second.status, 429)
  t.ok(second.json && second.json.error)
  for (const resolve of waiting.splice(0)) resolve({ ok: true, ms: 1 })
  t.is((await first).status, 200)
  const next = x.call('POST', '/api/ping', { address: addrOf(3) })
  while (waiting.length === 0) await sleep(5)
  waiting[0]({ ok: false })
  t.alike((await next).json, { address: addrOf(3), ok: false }, 'and the next, once it is done')
})
