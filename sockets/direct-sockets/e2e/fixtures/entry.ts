import { createDirectSockets } from "../../src/index.js";

// The Playwright test passes the relay's ws:// URL via the page query string.
const url = new URLSearchParams(location.search).get("relay");
if (!url) throw new Error("missing ?relay= query parameter");

// Install the polyfill globals (TCPSocket / UDPSocket / TCPServerSocket) in the page.
createDirectSockets({ url }).install();

// Helper the test drives via page.evaluate: connect, write `text`, read the echo,
// and return it as a string — exercising the real global TCPSocket + WHATWG streams.
(window as unknown as Record<string, unknown>).echo = async (port: number, text: string): Promise<string> => {
  const TCPSocket = (window as unknown as Record<string, unknown>).TCPSocket as new (
    address: string,
    port: number,
  ) => { opened: Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<BufferSource> }> };

  const socket = new TCPSocket("127.0.0.1", port);
  const { readable, writable } = await socket.opened;

  const w = writable.getWriter();
  await w.write(new TextEncoder().encode(text));
  await w.close();

  const r = readable.getReader();
  let out = "";
  for (;;) {
    const { value, done } = await r.read();
    if (done) break;
    out += new TextDecoder().decode(value);
  }
  return out;
};
