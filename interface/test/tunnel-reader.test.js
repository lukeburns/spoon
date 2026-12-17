const test = require('brittle')
const path = require('path')
const { spawn } = require('child_process')

const supported = process.platform === 'darwin' || process.platform === 'linux'

// Each tunnel reader used to be a blocking read on one of libuv's pool threads, held
// until a packet arrived. The pool has four: from the fifth tunnel, file reads, the
// store and DNS lookups waited for ever.
function run (args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'fixtures', 'many-readers.js'), ...args], {
      env: { ...process.env, UV_THREADPOOL_SIZE: '4' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    const killer = setTimeout(() => child.kill('SIGKILL'), 10000)
    child.on('exit', (code, sig) => {
      clearTimeout(killer)
      resolve({ code: sig || code, out, err, lines: out.trim().split('\n') })
    })
  })
}

test('eight tunnel readers leave the thread pool of four free', { skip: !supported, timeout: 20000 }, async (t) => {
  const { code, out, err, lines } = await run([])
  t.is(lines[0], 'readFile: ok', 'a file is read while eight readers wait')
  t.is(lines[1], 'packets: true,true,true', 'packets arrive whole, one per event')
  t.is(lines[2], 'closed: 8', 'every reader closes its descriptor, once')
  t.is(lines.length, 3, out)
  t.is(code, 0, 'the process ends by itself once the readers are closed ' + err)
})

test('process.exit() is not held up by open tunnel readers', { skip: !supported, timeout: 20000 }, async (t) => {
  const { code, out, err } = await run(['exit'])
  t.is(out, 'readFile: ok\nexiting\n')
  t.is(code, 0, 'exits, rather than waiting for a packet that never comes ' + err)
})
