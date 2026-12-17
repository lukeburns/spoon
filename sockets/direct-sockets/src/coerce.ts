// capnweb serializes Uint8Array but not ArrayBuffer/other views. Normalize here.
export function toUint8Array(source: ArrayBufferView | ArrayBuffer): Uint8Array {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  const view = source as ArrayBufferView;
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

// Wrap a capnweb-bridged writable so callers may write any BufferSource,
// while only Uint8Array crosses the wire.
export function coerceByteWritable(inner: WritableStream<Uint8Array>): WritableStream<ArrayBufferView | ArrayBuffer> {
  const writer = inner.getWriter();
  return new WritableStream<ArrayBufferView | ArrayBuffer>({
    write: (c) => writer.write(toUint8Array(c)),
    close: () => writer.close(),
    abort: (r) => writer.abort(r),
  });
}
