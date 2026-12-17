// Direct Sockets is loose about error types; we approximate the spec with a
// DOMException-like "NetworkError". Centralized so it is easy to refine.
//
// NOTE: capnweb 0.8.0 serializes errors as ["error", name, message] and
// reconstructs them using only built-in constructors, so a custom `.name`
// like "NetworkError" is LOST across an RPC round-trip. To preserve the
// errno across RPC we also attach it as an own-enumerable `.code` property
// (own-enumerable properties survive capnweb serialization).
export function mapNodeError(err: NodeJS.ErrnoException): Error & { code?: string } {
  const code = err?.code;
  const mapped: Error & { code?: string } = new Error(`${code ? code + ": " : ""}${err?.message ?? "network error"}`);
  mapped.name = "NetworkError";
  if (code) mapped.code = code;
  return mapped;
}
