/**
 * The reading thread of fd-reader.js. It never returns to its event loop: it waits
 * in poll() on the wake-up pipe and every descriptor it was given, reads one packet
 * from each that is ready, and posts what it read. Messages from the main thread
 * are taken when the wake-up pipe says there are some.
 */
const fs = require('fs')
const { parentPort, workerData, receiveMessageOnPort } = require('worker_threads')
const koffi = require('koffi')

const { wakeR, woken, libc } = workerData
const nfds = process.platform === 'linux' ? 'unsigned long' : 'unsigned int'
const poll = koffi.load(libc).func(`int poll(void *fds, ${nfds} n, int timeout)`)

const POLLIN = 0x1
const SLOT = 8 // struct pollfd { int fd; short events; short revents; }
const scratch = Buffer.alloc(65536)
const sink = Buffer.alloc(64)

/** @type {{ id: number, fd: number }[]} */
let watched = []
let set = Buffer.alloc(0)

function rebuild () {
  set = Buffer.alloc(SLOT * (watched.length + 1))
  set.writeInt32LE(wakeR, 0)
  set.writeInt16LE(POLLIN, 4)
  watched.forEach((w, i) => {
    set.writeInt32LE(w.fd, SLOT * (i + 1))
    set.writeInt16LE(POLLIN, SLOT * (i + 1) + 4)
  })
}

function unwatch (id) {
  watched = watched.filter((w) => w.id !== id)
}

rebuild()
for (;;) {
  const ready = poll(set, watched.length + 1, -1)
  if (Atomics.load(woken, 1) === 1) break // the process is exiting
  if (ready < 0) {
    const e = koffi.errno()
    if (e === 4 /* EINTR */ || e === 11 || e === 35 /* EAGAIN */) continue
    throw new Error('fd-reader: poll() failed, errno ' + e)
  }

  const out = []
  const transfer = []
  let changed = false

  for (let i = 0; i < watched.length; i++) {
    if (set.readInt16LE(SLOT * (i + 1) + 6) === 0) continue
    const w = watched[i]
    try {
      const n = fs.readSync(w.fd, scratch, 0, scratch.length, null)
      if (n > 0) {
        const data = new Uint8Array(n)
        scratch.copy(data, 0, 0, n)
        out.push({ id: w.id, data })
        transfer.push(data.buffer)
      } else {
        out.push({ id: w.id, end: true })
        w.gone = true
        changed = true
      }
    } catch (err) {
      if (err.code === 'EAGAIN' || err.code === 'EINTR') continue
      out.push({ id: w.id, error: { code: err.code, message: err.message } })
      w.gone = true
      changed = true
    }
  }
  if (changed) watched = watched.filter((w) => !w.gone)

  let stop = false
  if (set.readInt16LE(6) !== 0) {
    fs.readSync(wakeR, sink, 0, sink.length, null)
    Atomics.store(woken, 0, 0)
    let m
    while ((m = receiveMessageOnPort(parentPort))) {
      const msg = m.message
      if (msg.add) {
        watched.push({ id: msg.add, fd: msg.fd })
      } else if (msg.remove) {
        unwatch(msg.remove)
        out.push({ id: msg.remove, removed: true })
      } else if (msg.stop) {
        stop = true
      }
      changed = true
    }
  }

  if (out.length > 0) parentPort.postMessage(out, transfer)
  if (stop) break
  if (changed) rebuild()
}
parentPort.close()
