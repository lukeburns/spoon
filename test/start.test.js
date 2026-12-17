// bin/spoon.js with a tunnel that carries nothing, so no root: what it starts, it ends.
const test = require('brittle')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn, spawnSync } = require('child_process')

const BIN = path.join(__dirname, '../bin/spoon.js')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let port = 9150

function begin (t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spoon-'))
  const env = { ...process.env, SPOON_CORE_TUNNEL: 'fake', SPOON_HOME: home, SPOON_PORT: String(port++), SPOON_HELPER_PORT: String(port++) }
  const p = spawn(process.execPath, [BIN, 'start'], { env })
  const x = { p, env, out: '', code: undefined, ask: (...args) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8' }) }
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { x.out += d })
  p.on('exit', (code) => { x.code = code })
  x.until = async (f) => { for (let i = 0; i < 150; i++) { if (await f()) return true; await wait(100) } return false }
  x.up = () => x.until(() => /listening on ws/.test(x.out))
  x.gone = () => x.until(async () => (await Promise.all([env.SPOON_PORT, env.SPOON_HELPER_PORT].map((n) => fetch('http://127.0.0.1:' + n).then(() => 1, () => 0)))).every((up) => !up))
  t.teardown(async () => { p.kill('SIGKILL'); await x.gone(); fs.rmSync(home, { recursive: true, force: true }) })
  return x
}

test('it starts the network and the helper, answers questions, and ends both', { timeout: 60000 }, async (t) => {
  const x = begin(t)
  t.ok(await x.up(), x.out)
  const address = x.ask('address').stdout.trim()
  t.ok(/^2001:2[0-9a-f]:/.test(address))
  t.is(x.ask('open', 'udp', '4242').status, 0)
  t.alike(JSON.parse(x.ask('state').stdout).filter.open, [{ proto: 'udp', port: 4242 }])
  t.is(x.ask('close', 'udp', '4242').status, 0)
  t.alike(JSON.parse(x.ask('state').stdout).filter.open, [])
  t.ok(/^ff15:/.test(x.ask('join', 'garden').stdout))
  t.ok(/usage/.test(x.ask('open', 'nonsense').stderr))
  t.ok(/already running/.test(x.ask('start').stderr))
  const at = 'http://127.0.0.1:' + x.env.SPOON_HELPER_PORT
  t.ok((await (await fetch(at + '/')).text()).includes('direct-sockets.js'), 'the hello page')
  t.is((await fetch(at + '/direct-sockets.js')).status, 200)
  t.is((await fetch(at + '/find/group.js')).status, 200)
  x.p.kill('SIGINT')
  t.ok(await x.until(() => x.code !== undefined))
  t.is(x.code, 0)
  t.ok(await x.gone(), 'neither is left')
  t.ok(/not running/.test(x.ask('address').stderr))
})

test('killed outright, it leaves neither running', { timeout: 60000 }, async (t) => {
  const x = begin(t)
  t.ok(await x.up(), x.out)
  x.p.kill('SIGKILL')
  t.ok(await x.gone())
})
