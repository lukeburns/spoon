import { newWebSocketRpcSession, type RpcStub } from "capnweb";
import type { SocketFactory } from "@sockets/protocol";
import { domError, type CodedError } from "./errors.js";

/**
 * One connection to the helper. It is good until its WebSocket closes or never
 * opens; then `dead` is set, and sockets made on it fail with `cause`, whose code
 * says why: NO_HELPER (the helper is not answering, or went away) or NO_DAEMON
 * (the helper is there, but the overlay daemon behind it went away).
 */
export interface Connection {
  factory: RpcStub<SocketFactory>;
  readonly dead: boolean;
  /** The error a socket of this connection should give: the connection's, if it failed. */
  failure(e: unknown): unknown;
  close(): void;
}

/** The helper closes a page's connection with this when its daemon went away. */
export const DAEMON_GONE = 4001;

export function failure(code: string, message: string): CodedError {
  return domError("NetworkError", code + ": " + message, code);
}

export function openConnection(url: string): Connection {
  let cause: CodedError | undefined;
  const fail = (err: CodedError) => { cause ??= err; };
  const ws = new WebSocket(url);
  // Listened to before the RPC session listens, so the cause is known before any
  // call it rejects is.
  ws.addEventListener("close", (e: CloseEvent) => fail(e.code === DAEMON_GONE
    ? failure("NO_DAEMON", "the overlay daemon is not running on this machine")
    : failure("NO_HELPER", "the sockets helper is not answering at " + url)));
  ws.addEventListener("error", () => fail(failure("NO_HELPER", "the sockets helper is not answering at " + url)));
  const factory = newWebSocketRpcSession<SocketFactory>(ws as unknown as WebSocket);
  return {
    factory,
    get dead() { return cause !== undefined; },
    failure: (e) => cause ?? e,
    close() { fail(failure("NO_HELPER", "closed")); factory[Symbol.dispose]?.(); try { ws.close(); } catch { /* closed */ } },
  };
}
