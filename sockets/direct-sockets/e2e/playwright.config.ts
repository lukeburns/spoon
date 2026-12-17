import { defineConfig, devices } from "@playwright/test";

// Fixed localhost origin for the static fixtures server (see serve.mjs).
// Served over plain http on 127.0.0.1 — a localhost-equivalent secure context —
// so the page can open `ws://127.0.0.1:<relay>` without any mixed-content block.
const HOST = "127.0.0.1";
const PORT = 5599;
const ORIGIN = `http://${HOST}:${PORT}`;
const here = import.meta.dirname;

export default defineConfig({
  // Only pick up the browser e2e files in this directory; this keeps Playwright
  // and vitest from colliding (vitest's include is **/test/**/*.test.ts — e2e
  // lives in e2e/, not test/, and uses the .e2e.ts suffix).
  testDir: here,
  testMatch: "**/*.e2e.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: "list",
  timeout: 30_000,
  use: {
    baseURL: ORIGIN,
    trace: "off",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: "node serve.mjs",
    cwd: here,
    env: { E2E_HOST: HOST, E2E_PORT: String(PORT) },
    url: `${ORIGIN}/page.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
