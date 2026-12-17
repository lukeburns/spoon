import { test, expect } from "@playwright/test";
import { createServer } from "node:net";
import { createSocketServer, allowAll } from "@sockets/server";

test("browser page round-trips bytes via the polyfill", async ({ page }) => {
  // A plain Node TCP echo backend on an ephemeral port.
  const echo = createServer((s) => s.pipe(s));
  const echoPort: number = await new Promise((res) =>
    echo.listen(0, "127.0.0.1", () => {
      const a = echo.address();
      res(typeof a === "object" && a ? a.port : 0);
    }),
  );

  // A real @sockets/server relay on an ephemeral port; the browser talks to it
  // over capnweb/WebSocket and it owns the real Node sockets to the echo backend.
  const relay = await createSocketServer({ port: 0, socketPolicy: allowAll });

  try {
    await page.goto(`/page.html?relay=${encodeURIComponent(relay.url)}`);
    const out = await page.evaluate(
      ([p]) => (window as unknown as { echo: (port: number, text: string) => Promise<string> }).echo(p, "browser-hello"),
      [echoPort] as const,
    );
    expect(out).toBe("browser-hello");
  } finally {
    await relay.close();
    await new Promise<void>((res) => echo.close(() => res()));
  }
});
