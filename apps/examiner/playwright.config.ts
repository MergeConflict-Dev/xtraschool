import { defineConfig } from '@playwright/test'

/**
 * End-to-end against the real Electron app (EX-015).
 *
 * Separate from vitest on purpose. The vitest suite runs under Node with
 * Electron mocked, which is right for 350-odd fast tests and cannot answer
 * the only question that matters here: does the application start on a real
 * machine and do the things an examiner does. The failures this catches —
 * a native module built for the wrong ABI, a preload that did not attach, a
 * window that never shows — are invisible to a mocked suite by construction.
 *
 * It runs against `out/`, so `pnpm build` has to have happened. Deliberately
 * not wired to a `webServer`-style auto-build: a test run that silently
 * rebuilds is a test run that can pass against code you are not looking at.
 */
export default defineConfig({
  testDir: './e2e',
  // One at a time. Every test launches Electron, and the app takes a
  // single-instance lock — parallel runs would mostly be testing that lock.
  workers: 1,
  fullyParallel: false,
  // Launching Electron and opening a database is seconds, not milliseconds.
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // A flaky e2e that passes on retry hides exactly the startup races this
  // suite exists to find.
  retries: 0,
  reporter: process.env['CI'] ? [['github'], ['list']] : [['list']],
  use: {
    trace: 'retain-on-failure',
    video: 'off',
  },
})
