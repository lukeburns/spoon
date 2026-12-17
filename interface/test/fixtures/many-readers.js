// Run by tunnel-reader.test.js in a process of its own, with a thread pool of four.
// Opens eight tunnel readers over fifos (which, like a tunnel, give nothing until
// something is written) and reports, a line at a time, what still works.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const darwin = process.platform === 'darwin'
const { over } = darwin ? require('../../lib/darwin') : require('../../lib/linux')
const say = (line) => process.stdout.write(line + '\n')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spoon-readers-'))
const ios = []
for (let i = 0; i < 8; i++) {
  const p = path.join(dir, 'f' + i)
  execFileSync('mkfifo', [p])
  const fd = fs.openSync(p, fs.constants.O_RDWR)
  const io = over(fd)
  io.reader.on('data', () => {}) // reading starts when somebody listens
  ios.push({ fd, io })
}

// An IPv6 packet as the tunnel hands it over: on macOS, behind a 4-byte family prefix.
const packet = Buffer.alloc(48, 7)
packet[0] = 0x60
const framed = darwin ? Buffer.concat([Buffer.from([0, 0, 0, 30]), packet]) : packet

const late = setTimeout(() => { say('readFile: starved'); process.exit(1) }, 3000)
fs.readFile(__filename, (err) => {
  clearTimeout(late)
  say(err ? 'readFile: ' + err.message : 'readFile: ok')

  if (process.argv[2] === 'exit') {
    // As the daemon ends: process.exit() with every tunnel still open.
    say('exiting')
    process.exit(0)
  }

  const seen = []
  const last = ios[7]
  last.io.reader.on('data', (buf) => {
    const ip = last.io.unframe(buf)
    seen.push(ip && ip.equals(packet))
    if (seen.length < 3) return fs.writeSync(last.fd, framed)
    say('packets: ' + seen.join(','))
    let closed = 0
    for (const { fd, io } of ios) {
      io.reader.on('close', () => {
        let open = true
        try { fs.fstatSync(fd) } catch (_) { open = false }
        if (open) say('fd left open: ' + fd)
        if (++closed === ios.length) {
          say('closed: ' + closed)
          fs.rmSync(dir, { recursive: true, force: true })
          // Nothing is left to keep the process alive: it ends by itself, or the test times out.
        }
      })
      io.reader.destroy()
      io.reader.destroy() // twice is once
    }
  })
  last.io.reader.on('error', (e) => say('reader error: ' + e.message))
  // Three packets, each written once the one before has arrived: a fifo, unlike a
  // tunnel, would hand over two waiting packets as one read.
  fs.writeSync(last.fd, framed)
})
