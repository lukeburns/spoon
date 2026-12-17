// Errors as the spec names them: DOMExceptions ("NetworkError", "NotAllowedError",
// "InvalidStateError") and TypeErrors.
//
// An extension: an error that came from the network, the helper or the connection
// to it carries the helper's reason as an own `code` property, a string
// (ECONNREFUSED, EADDRINUSE, EPERM, EBUSY, NO_HELPER, NO_DAEMON...), or undefined
// when there is none. It shadows DOMException's legacy numeric `code` getter on
// those errors (NetworkError's would be 19). Errors the polyfill raises itself
// (InvalidStateError, TypeError) have no own `code`.

export type CodedError = DOMException & { readonly code: string | undefined };

export function domError(name: string, message: string, code?: string): CodedError {
  const e = new DOMException(message, name);
  Object.defineProperty(e, "code", { value: code, enumerable: true, configurable: true, writable: false });
  return e as CodedError;
}

export const invalidState = (message: string) => new DOMException(message, "InvalidStateError");

/** Names for the helper's codes; anything else the network said is a NetworkError. */
const NAMES: Record<string, string> = { EPERM: "NotAllowedError" };

/**
 * The error the page sees for one from the helper. Over Cap'n Web an error keeps
 * its message and own `code` but loses a custom name, so the name comes from the code.
 */
export function fromWire(e: unknown): unknown {
  if (e instanceof DOMException) return e;
  if (e instanceof TypeError) return e;
  const err = e as { code?: unknown; message?: unknown } | undefined;
  const code = typeof err?.code === "string" ? err.code : undefined;
  const message = typeof err?.message === "string" ? err.message : String(e);
  return domError((code && NAMES[code]) || "NetworkError", message, code);
}
