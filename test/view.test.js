const test = require('brittle')
const { view, portOf, HELLO } = require('../lib/view')

const me = '2001:2b:be1d:f89d:1c38:8cfc:7f91:44e2'
const other = '2001:2b:fb7b:d572:fe3d:2b0e:226a:855b'
const quiet = { address: me, peers: [], contexts: [], filter: { open: [], listening: [] } }

test('a quiet computer: its address, and that nothing is open', (t) => {
  const text = view(quiet).join('\n')
  t.ok(text.includes(me) && text.includes('nothing: others can ping you') && text.includes('nobody right now'))
})

test('what is open, who is there, and each site', (t) => {
  const text = view({
    ...quiet,
    filter: { open: [{ proto: 'tcp', port: 8080 }], listening: [{ proto: 'tcp', port: 80 }, { proto: 'tcp', port: 8080 }, { proto: 'udp', port: 65131 }] },
    peers: [{ address: other, connected: 250 }],
    contexts: [{ label: 'web:~x', origin: 'http://localhost:8010', address: other, open: [], listening: [{ proto: 'tcp', port: 7000 }, { proto: 'tcp', port: 7001 }], peers: [{}] }]
  }).join('\n')
  t.ok(/tcp 80 +a program is listening/.test(text))
  t.ok(/tcp 8080 +opened/.test(text))
  t.absent(text.includes('65131'), 'a port only for sending is not shown')
  t.ok(text.includes(other + ' ') && text.includes('4 min'))
  t.ok(/http:\/\/localhost:8010\n.*1 peer {2}tcp 7000 7001/.test(text))
})

test('a site cannot rewrite the terminal, and no line is wider than it', (t) => {
  const lines = view({ ...quiet, contexts: [{ label: 'x', origin: 'http://a\x1b[2J\r\n' + 'b'.repeat(300), address: me }] }, { width: 60, message: 'no\x1b]0;x\x07' })
  t.absent(/[\u0000-\u001f]/.test(lines.join('')))
  t.ok(lines.every((l) => l.length <= 60))
})

test('links: the hello page and web sites, whole even when cut short, and nothing else', (t) => {
  const long = 'http://' + 'b'.repeat(80) + '.localhost'
  const s = { ...quiet, contexts: [long, 'file:///etc/passwd', 'javascript:alert(1)', 'http://a\x1b]8;;http://evil\x07'].map((origin) => ({ origin, address: me })) }
  const text = view(s, { width: 60, links: true }).join('\n')
  t.alike([...text.matchAll(/\x1b\]8;;([^\x07\x1b]+)\x1b\\/g)].map((m) => m[1]), [HELLO, long + '/'])
  t.is(text.replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, ''), view(s, { width: 60 }).join('\n'), 'and they take no room')
})

test('no answer yet', (t) => t.ok(view(null, { message: 'starting' }).join('\n').includes('not answering')))

test('a port as typed', (t) => {
  t.alike(portOf('8080'), { proto: 'tcp', port: 8080 })
  t.alike(portOf(' udp 42 '), { proto: 'udp', port: 42 })
  t.alike(portOf('TCP:80'), { proto: 'tcp', port: 80 })
  for (const bad of ['', '0', '65536', 'icmp 1', '80 81']) t.is(portOf(bad), null)
})
