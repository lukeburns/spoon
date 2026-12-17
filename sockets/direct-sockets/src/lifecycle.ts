// A socket's life as the spec has it: it is open while either of its streams is
// active (readable, writable); when both are closed or errored, the socket is
// closed (here: the helper is told to close it) and `closed` settles, rejected
// with a stream's stored error if one errored, else resolved. The spec's "handle
// closing the readable/writable stream" steps.
//
// Two things the spec leaves to the implementation, decided here:
// - aborting the writable (as close() does) is a graceful end, not an error;
// - when the socket itself fails (the helper reports an error, or the connection
//   to the helper is lost), both streams are errored with that NetworkError.
import { invalidState } from "./errors.js";

export interface WireHandle {
  close(): Promise<void>;
  getClosed(): Promise<void>;
}

export type OpenState = "opening" | "open" | "failed";

export class Lifecycle {
  readonly closed: Promise<void>;
  #resolve!: () => void;
  #reject!: (e: unknown) => void;
  #settled = false;
  #readable = true;
  #writable: boolean;
  #readErr: unknown;
  #writeErr: unknown;
  #wire?: WireHandle & { [Symbol.dispose]?(): void };
  #fail: Array<(e: unknown) => void> = [];
  state: OpenState = "opening";

  /** `hasWritable`: false for a TCPServerSocket, whose life is its readable's. */
  constructor(hasWritable: boolean) {
    this.#writable = hasWritable;
    this.closed = new Promise<void>((res, rej) => { this.#resolve = res; this.#reject = rej; });
    this.closed.catch(() => {}); // a page that never looks at `closed` is not told
  }

  get settled(): boolean { return this.#settled; }
  /** Closed, or on its way: both streams are done. */
  get ending(): boolean { return this.#settled || (!this.#readable && !this.#writable); }

  /** opened rejected: closed rejects with the same error. */
  failOpen(e: unknown): void {
    this.state = "failed";
    this.#settle(e);
  }

  /** opened resolved: from now on the streams decide. */
  open(wire: WireHandle, onFail: Array<(e: unknown) => void>): void {
    this.state = "open";
    this.#wire = wire;
    this.#fail = onFail;
  }

  /** The socket itself failed: error both streams (they report back here). */
  fail(e: unknown): void {
    if (this.#settled) return;
    for (const f of this.#fail) f(e);
    this.readableDone(e);
    this.writableDone(e);
  }

  readableDone(err?: unknown): void {
    if (!this.#readable) return;
    this.#readable = false;
    this.#readErr = err;
    if (!this.#writable) void this.#finish(this.#writeErr ?? this.#readErr);
  }

  writableDone(err?: unknown): void {
    if (!this.#writable) return;
    this.#writable = false;
    this.#writeErr = err;
    if (!this.#readable) void this.#finish(this.#readErr ?? this.#writeErr);
  }

  async #finish(err: unknown): Promise<void> {
    const wire = this.#wire;
    if (wire) {
      await wire.close().catch(() => {});
      try { wire[Symbol.dispose]?.(); } catch { /* gone */ }
    }
    this.#settle(err);
  }

  #settle(err: unknown): void {
    if (this.#settled) return;
    this.#settled = true;
    if (err === undefined) this.#resolve(); else this.#reject(err);
  }

  /**
   * The spec's close() steps, but for cancelling and aborting, which the caller
   * does (`release`), since only it holds the streams.
   */
  close(locked: () => boolean, release: () => void): Promise<void> {
    if (this.state !== "open") return Promise.reject(invalidState("the socket is not open: its opened promise has not resolved"));
    if (this.#settled) return this.closed;
    if (locked()) return Promise.reject(invalidState("the socket's readable or writable is locked: release or cancel its reader and writer first"));
    release();
    return this.closed;
  }
}
