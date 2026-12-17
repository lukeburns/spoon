// The address that means "the spoon here": its place among the others, and what it passes on.
const test = require('brittle')
const net = require('net')
const a = require('../lib/address')
const { HERE, openHere } = require('../lib/here')

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const up = (here) => new Promise((resolve) => here.server.once('listening', () => resolve(here.server.address().port)))

test('it is in the prefix, so the route has it, and can be no key\'s', (t) => {
  const b = a.parse(HERE)
  t.ok(a.inPrefix(b))
  t.is(b[3] & 0x0f, 0, 'the reserved OGA id')
  t.not(a.OGA_ID, 0)
  t.is(a.format(b), HERE)
})

test('bytes go to the helper and back, and one side ending is not both', async (t) => {
  const helper = net.createServer({ allowHalfOpen: true }, (s) => { let got = ''; s.on('data', (d) => { got += d }).on('end', () => s.end('you said ' + got)) })
  const here = openHere({ host: '127.0.0.1', port: 0, helper: await listen(helper) })
  t.teardown(() => { here.close(); helper.close() })
  const c = net.connect({ host: '127.0.0.1', port: await up(here), allowHalfOpen: true })
  let back = ''
  c.on('data', (d) => { back += d })
  c.end('hello')
  await new Promise((resolve) => c.on('end', resolve))
  t.is(back, 'you said hello')
})

test('no helper: the connection ends; the port taken: said, and nothing thrown', async (t) => {
  const free = net.createServer(); const nobody = await listen(free); free.close()
  const here = openHere({ host: '127.0.0.1', port: 0, helper: nobody })
  t.teardown(() => here.close())
  const port = await up(here)
  await new Promise((resolve) => net.connect(port, '127.0.0.1').on('error', () => {}).on('close', resolve))
  const said = []
  const second = openHere({ host: '127.0.0.1', port, helper: nobody, log: (x) => said.push(x) })
  await new Promise((resolve) => second.server.once('error', () => setImmediate(resolve)))
  t.ok(/EADDRINUSE/.test(said[0]), said[0])
  second.close()
})
