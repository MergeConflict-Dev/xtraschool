import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test'

import { PACKAGE_DIR, launchArgs, launchEnv } from './support'

/**
 * The whole job, end to end (EX-015): sign in, sync, run a session, read the
 * summary.
 *
 * Against `scripts/fake-portal.mjs`, because `PT-041` and `PT-042` do not
 * exist yet — so this proves the app's half of the contract and the shape of
 * the requests, not that the real portal answers them. That distinction is
 * the single biggest untested risk in this app and is worth keeping in mind
 * when this suite is green.
 */

const PORT = 8799
const PORTAL = `http://127.0.0.1:${PORT}`

let portal: ChildProcess
let codes: string[] = []
let app: ElectronApplication

test.beforeAll(async () => {
  codes = []
  portal = spawn(process.execPath, [join(PACKAGE_DIR, 'scripts', 'fake-portal.mjs')], {
    cwd: PACKAGE_DIR,
    env: { ...launchEnv(), FAKE_PORTAL_PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  // The stub prints the code where the email would have gone. Scraping its
  // output is how a test signs in without a mailbox.
  portal.stdout?.on('data', (chunk: Buffer) => {
    const match = /code for .*?: (\d{6})/.exec(chunk.toString())
    if (match?.[1]) codes.push(match[1])
  })

  // Any answer proves it is listening. There is no /health route, and the
  // one endpoint that exists without a token answers 401 -- which is still a
  // reply from a running server.
  await waitFor(async () => {
    const response = await fetch(`${PORTAL}/auth/examiner/me`).catch(() => null)
    return response !== null
  }, 'the fake portal to come up')
})

test.afterAll(() => {
  portal?.kill()
})

test.afterEach(async () => {
  await app?.close()
})

async function signIn(window: Page, email = 'examiner@school.example'): Promise<void> {
  // How many codes the portal had issued before this request. Waiting for
  // `codes.length > 0` instead would take the PREVIOUS test's code, which is
  // already there -- and a stale code is refused, so the second test in the
  // file would fail at sign-in while the first passed.
  const before = codes.length

  await window.getByLabel(/email address/i).fill(email)
  await window.getByRole('button', { name: /email me a code/i }).click()

  await waitFor(() => codes.length > before, 'the portal to issue a code')
  const code = codes[codes.length - 1]
  if (!code) throw new Error('no code was captured')

  // Typed into the first box and left to advance on its own, which exercises
  // the auto-advance rather than assuming it. `getByLabel(/six-digit code/)`
  // would match the wrapping group, not an input.
  await window.getByLabel('Digit 1 of 6').click()
  await window.keyboard.type(code)
  await expect(syncButton(window)).toBeVisible({ timeout: 20_000 })
}

/**
 * The Sync button in the top bar.
 *
 * Scoped to the banner because there are two of them on the first screen: one
 * in the bar, reachable from every screen, and one on the sync card. Asked
 * for by name alone the locator matches both, and Playwright refuses to
 * guess between them rather than picking the first -- which is what had
 * every test in this file failing before it reached what it was testing.
 *
 * The bar is the one to drive: it is the control that exists on all
 * screens, so a test that uses it keeps working wherever it is used.
 */
function syncButton(window: Page) {
  return window.getByRole('banner').getByRole('button', { name: /sync/i })
}

async function start(): Promise<Page> {
  const userData = mkdtempSync(join(tmpdir(), 'examiner-e2e-'))
  app = await electron.launch({
    args: launchArgs(userData),
    cwd: PACKAGE_DIR,
    env: launchEnv({ EXAMINER_PORTAL_URL: PORTAL }),
  })
  return app.firstWindow()
}

test('signs in with a code from the portal', async () => {
  const window = await start()
  await signIn(window)

  // The first screen, which only renders once there is a session.
  await expect(syncButton(window)).toBeVisible()
})

test('syncs the word list down', async () => {
  const window = await start()
  await signIn(window)

  await syncButton(window).click()

  // The stub seeds a word list. There is no table to count any more -- the
  // first screen says how many words are on this computer rather than
  // listing them -- so what proves the sync landed is the count turning
  // into a number and the way into a session opening behind it.
  await expect(window.getByText('Words on this computer')).toBeVisible({ timeout: 30_000 })
  await expect(window.getByRole('button', { name: /set up a session/i })).toBeEnabled({
    timeout: 30_000,
  })
})

test('runs a session and reaches the summary', async () => {
  const window = await start()
  await signIn(window)
  await syncButton(window).click()

  // Enabled, not merely present. The card renders before the sync lands --
  // saying "No words yet" -- so waiting for the card alone would click Set
  // up a session while there is still nothing to draw from.
  const setUp = window.getByRole('button', { name: /set up a session/i })
  await expect(setUp).toBeEnabled({ timeout: 30_000 })
  await setUp.click()

  // The portal was actually asked, and answered.
  //
  // This line is the only check anywhere that the whole path works: the
  // renderer's IPC call, the main process's bound `authed`, the HTTP verb
  // it goes out with, and the stub's reply. Every unit test either mocks
  // `authed` or builds its own wrapper, and a wrapper that dropped the
  // method -- which is what shipped once -- still type-checks, still
  // passes all of them, and shows this note on every laptop while
  // offering contests the portal has turned off.
  await expect(window.getByText(/Could not check with the portal/i)).toHaveCount(0)

  // Scope, then level: an empty combination cannot be chosen at all, so the
  // order matters to the screen as well as to the examiner. One contest --
  // the pools were split in two and the combined option is gone.
  await window.getByRole('radio', { name: 'State Level', exact: true }).click()
  await window.getByRole('radio', { name: /round 1/i }).click()
  await window
    .getByRole('button', { name: /continue|start/i })
    .last()
    .click()

  // EX-017's pre-flight sits between setup and the stage, and it cannot be
  // skipped: a session that starts wrong cannot be un-shown to the students
  // already watching.
  await expect(window.getByText(/before you share your screen/i)).toBeVisible({ timeout: 20_000 })
  await window.getByRole('button', { name: /start/i }).last().click()

  // Each round now opens with its instruction slide, which the examiner
  // reads out before the first word.
  await expect(window.getByRole('heading', { name: /spelling round/i })).toBeVisible({
    timeout: 20_000,
  })
  await window.getByRole('button', { name: /begin round/i }).click()

  // The stage. The word itself must not be on it -- that is the whole point
  // of the examiner's card being a separate window.
  await expect(window.getByText(/word 1/i)).toBeVisible({ timeout: 20_000 })

  // EX-010: the card is a second window, and it opens with the session.
  await waitFor(() => app.windows().length === 2, 'the examiner card to open')

  // Ending asks first. It is the one irreversible control on the stage, and
  // it sits a reach from the button pressed once per word.
  //
  // Exact names on both: `/end session/i` matches the trigger *and* the
  // dialog's confirm, so once the dialog is up that locator is ambiguous
  // and Playwright's strict mode fails on it rather than on anything real.
  await window.getByRole('button', { name: 'End Session', exact: true }).click()
  await expect(window.getByRole('alertdialog')).toBeVisible({ timeout: 10_000 })
  await window.getByRole('button', { name: 'End session', exact: true }).click()

  await expect(window.getByText(/next student/i)).toBeVisible({ timeout: 20_000 })

  // And it closes with it. A card left open shows the last child's word on
  // top of everything until somebody notices.
  await waitFor(() => app.windows().length === 1, 'the examiner card to close')
})

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  what: string,
  timeout = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await condition()) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`timed out waiting for ${what}`)
}
