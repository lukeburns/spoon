/**
 * Read packets from tunnel descriptors without holding a thread of libuv's pool.
 *
 * `fs.createReadStream('', { fd })` on a tunnel is a blocking read on a pool thread,
 * held until a packet arrives. The pool has four threads, so four idle tunnels were
 * enough to stop every file read, store operation and DNS lookup in the process.
 *
 * Here one worker thread waits in poll() on every tunnel at once and hands each
 * packet to the main thread. The pool is not involved, however many tunnels are open.
 * The worker starts with the first reader and ends with the last.
 */
const fs = require('fs')
const path = require('path')
const { Readable } = require('stream')
const { Worker } = require('worker_threads')
const koffi = require('koffi')

const LIBC = process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6'
let pipeFn = null
function pipe () {
  if (!pipeFn) pipeFn = koffi.load(LIBC).func('int pipe(_Out_ int *fds)')
  const fds = [0, 0]
  if (pipeFn(fds) < 0) throw new Error('fd-reader: pipe() failed')
  return fds
}

const WAKE = Buffer.from([1])
let hub = null
let nextId = 1

class Hub {
  constructor () {
    this.readers = new Map()
    ;[this.wakeR, this.wakeW] = pipe()
    // [0]: 1 while a wake-up byte is in the pipe and not yet taken: one byte is enough.
    // [1]: 1 once the process is exiting.
    this.woken = new Int32Array(new SharedArrayBuffer(8))
    this.worker = new Worker(path.join(__dirname, 'fd-reader-worker.js'), {
      workerData: { wakeR: this.wakeR, woken: this.woken, libc: LIBC }
    })
    this.worker.on('message', (batch) => this._onBatch(batch))
    this.worker.on('error', (err) => this._onGone(err))
    this.worker.on('exit', () => this._onGone(null))
    // process.exit() waits for every worker to end, and a thread inside poll() cannot
    // be interrupted: without this the process would never exit while a tunnel is open.
    this._onExit = () => {
      Atomics.store(this.woken, 1, 1)
      try { fs.writeSync(this.wakeW, WAKE) } catch (_) {}
    }
    process.on('exit', this._onExit)
  }

  _tell (msg) {
    this.worker.postMessage(msg)
    if (Atomics.compareExchange(this.woken, 0, 0, 1) === 0) fs.writeSync(this.wakeW, WAKE)
  }

  add (reader) {
    this.readers.set(reader._id, reader)
    this._tell({ add: reader._id, fd: reader.fd })
  }

  /** Ask the worker to stop watching; `done` runs once it has, and the fd may be closed. */
  remove (reader, done) {
    if (!this.worker) return done()
    reader._removed = done
    this._tell({ remove: reader._id })
  }

  _onBatch (batch) {
    for (const m of batch) {
      const reader = this.readers.get(m.id)
      if (!reader) continue
      if (m.data) {
        if (!reader.destroyed) reader.push(Buffer.from(m.data))
      } else if (m.removed) {
        this.readers.delete(m.id)
        reader._removed()
      } else if (m.end) {
        reader.push(null)
      } else if (m.error) {
        const err = new Error(m.error.message)
        err.code = m.error.code
        reader.destroy(err)
      }
    }
    if (this.readers.size === 0 && hub === this) {
      hub = null
      this._tell({ stop: true })
    }
  }

  _onGone (err) {
    if (!this.worker) return
    this.worker = null
    process.removeListener('exit', this._onExit)
    if (hub === this) hub = null
    try { fs.closeSync(this.wakeR) } catch (_) {}
    try { fs.closeSync(this.wakeW) } catch (_) {}
    // Only if the worker ended with readers still open, which it does not do by itself.
    for (const reader of this.readers.values()) {
      if (reader._removed) reader._removed()
      else reader.destroy(err || new Error('fd-reader: the reading thread ended'))
    }
    this.readers.clear()
  }
}

class FdReader extends Readable {
  constructor (fd) {
    super({ highWaterMark: 1024 * 1024 })
    this.fd = fd
    this._id = nextId++
    this._removed = null
    if (!hub) hub = new Hub()
    this._hub = hub
    this._hub.add(this)
  }

  _read () {}

  _destroy (err, cb) {
    // The descriptor is closed here and nowhere else, and only after the worker has
    // let go of it: closing a descriptor another thread is polling is not defined.
    this._hub.remove(this, () => fs.close(this.fd, (e) => cb(err || e)))
  }
}

/**
 * A stream of whatever each read() of `fd` returns: for a tunnel, one packet per
 * 'data' event. Destroying it closes the descriptor.
 *
 * @param {number} fd
 * @returns {import('stream').Readable}
 */
function createFdReader (fd) {
  return new FdReader(fd)
}

module.exports = { createFdReader }
