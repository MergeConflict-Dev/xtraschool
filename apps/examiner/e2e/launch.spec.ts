import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'

import { PACKAGE_DIR, electronBinary, launchArgs, launchEnv } from './support'

/**
 * Does the app start at all? (EX-015)
 *
 * First because everything else depends on it, and because starting is where
 * this app has historically failed in ways unit tests cannot see:
 *
 *  - `ELECTRON_RUN_AS_NODE` in the environment makes electron.exe start as
 *    plain Node, and the main process dies on `app.enableSandbox` with a
 *    message that does not mention the cause (see scripts/dev.mjs).
 *  - `better-sqlite3` is a native module. If its binary does not match
 *    Electron's ABI the app dies on `require`, and nothing a vitest run does
 *    would notice, because vitest runs under Node.
 *  - The single-instance lock means a forgotten copy makes a new one exit in
 *    under a second having drawn nothing. EX-004 was recorded as "NOT
 *    VERIFIED in a real Electron process" for exactly this reason.
 */

let app: ElectronApplication

test.afterEach(async () => {
  await app?.close()
})

test('starts, and gets as far as asking who you are', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'examiner-e2e-'))

  app = await electron.launch({
    args: launchArgs(userData),
    cwd: PACKAGE_DIR,
    env: launchEnv(),
  })

  const window = await app.firstWindow()

  // The sign-in screen, which means: Electron started, the sandbox was
  // accepted, the preload bridge attached, the database opened and its
  // migrations ran. That is most of the startup path in one assertion.
  await expect(window.getByRole('heading', { name: 'Sign in to run a session' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(window.getByLabel(/email address/i)).toBeVisible()
})

test('opens exactly one window, not the overlay as well', async () => {
  // The examiner card (EX-010) belongs to a session, not to the app. A card
  // on screen before anyone has signed in is a card sitting over whatever
  // the examiner is doing, showing nothing.
  const userData = mkdtempSync(join(tmpdir(), 'examiner-e2e-'))

  app = await electron.launch({
    args: launchArgs(userData),
    cwd: PACKAGE_DIR,
    env: launchEnv(),
  })

  await app.firstWindow()
  expect(app.windows()).toHaveLength(1)
})

test('refuses to run two copies at once', async () => {
  // A second copy would fight the first over the local database and the
  // audio device, and the examiner would have no idea why. EX-004 went
  // unverified in a real Electron process precisely because a forgotten
  // instance held this lock, so the behaviour is worth pinning down.
  const userData = mkdtempSync(join(tmpdir(), 'examiner-e2e-'))

  app = await electron.launch({
    args: launchArgs(userData),
    cwd: PACKAGE_DIR,
    env: launchEnv(),
  })
  await app.firstWindow()

  // Spawned directly rather than through Playwright: the second copy is
  // meant to exit immediately, and electron.launch() waits for a debugger
  // handshake that will never come.
  const second = spawn(electronBinary(), launchArgs(userData), {
    cwd: PACKAGE_DIR,
    env: launchEnv(),
    stdio: 'ignore',
  })

  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => {
      second.kill()
      resolve(null)
    }, 20_000)
    second.on('exit', (exitCode) => {
      clearTimeout(timer)
      resolve(exitCode)
    })
  })

  expect(code).not.toBeNull()
  // And the first copy is untouched.
  expect(app.windows().length).toBeGreaterThan(0)
})
