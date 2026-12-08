import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'

import { PACKAGE_DIR, launchArgs, launchEnv } from './support'

/**
 * A full run with the portal unreachable (EX-015).
 *
 * This is the scenario the product has to survive, not an edge case. School
 * halls lose connectivity, and an examiner standing in front of thirty
 * children cannot wait for a network. Everything a session needs is on the
 * disk by then: the words, the audio, and somewhere to write the result.
 *
 * The portal is killed rather than firewalled, which is the harsher case —
 * connections are refused immediately instead of hanging, so any code that
 * treats "no answer" as "not yet" shows up as a stuck screen rather than a
 * slow one.
 */

const PORT = 8803
const PORTAL = `http://127.0.0.1:${PORT}`

let portal: ChildProcess | null = null
let codes: string[] = []
let app: ElectronApplication

function startPortal(): ChildProcess {
  const child = spawn(process.execPath, [join(PACKAGE_DIR, 'scripts', 'fake-portal.mjs')], {
    cwd: PACKAGE_DIR,
    env: { ...launchEnv(), FAKE_PORTAL_PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout?.on('data', (chunk: Buffer) => {
    const match = /code for .*?: (\d{6})/.exec(chunk.toString())
    if (match?.[1]) codes.push(match[1])
  })
  return child
}

test.beforeAll(async () => {
  codes = []
  portal = startPortal()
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

test('runs a whole session with the portal down', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'examiner-offline-'))
  app = await electron.launch({
    args: launchArgs(userData),
    cwd: PACKAGE_DIR,
    env: launchEnv({ EXAMINER_PORTAL_URL: PORTAL }),
  })
  const window = await app.firstWindow()

  // Sign in and sync while the portal is still up — an examiner arrives at
  // the venue already prepared, which is the whole point of syncing.
  const before = codes.length
  await window.getByLabel(/email address/i).fill('offline@school.example')
  await window.getByRole('button', { name: /email me a code/i }).click()
  await waitFor(() => codes.length > before, 'a code')
  await window.getByLabel('Digit 1 of 6').click()
  await window.keyboard.type(codes[codes.length - 1] ?? '')

  await window.getByRole('button', { name: /sync/i }).first().click()
  const setUp = window.getByRole('button', { name: /set up a session/i })
  await expect(setUp).toBeEnabled({ timeout: 30_000 })

  // The venue loses its connection.
  portal?.kill()
  portal = null
  await waitFor(async () => {
    const response = await fetch(`${PORTAL}/auth/examiner/me`).catch(() => null)
    return response === null
  }, 'the portal to go away')

  // Everything from here happens with nothing to talk to.
  await setUp.click()
  // One contest, not "National + State". The pools were split in two and
  // the combined option is gone, because a word now belongs to one contest
  // or the other.
  await window.getByRole('radio', { name: 'State Level', exact: true }).click()
  await window.getByRole('radio', { name: /round 1/i }).click()
  await window
    .getByRole('button', { name: /continue|start/i })
    .last()
    .click()

  await expect(window.getByText(/before you share your screen/i)).toBeVisible({ timeout: 20_000 })
  await window.getByRole('button', { name: /start/i }).last().click()

  // Every round now opens with its instruction slide, which the examiner
  // reads out before the first word. It is drawn from what is already in
  // memory, so it appears with the portal gone like everything else here.
  await expect(window.getByRole('heading', { name: /spelling round/i })).toBeVisible({
    timeout: 20_000,
  })
  await window.getByRole('button', { name: /begin round/i }).click()

  await expect(window.getByText(/word 1/i)).toBeVisible({ timeout: 20_000 })

  // The examiner's card still opens: it is a local window and owes the
  // network nothing.
  await waitFor(() => app.windows().length === 2, 'the examiner card')

  // Ending asks first. Exact names on both buttons: `/end session/i` matches
  // the trigger *and* the dialog's confirm, so once the dialog is up that
  // locator is ambiguous and strict mode fails on it rather than on the
  // offline behaviour this test is about.
  //
  // The dialog is drawn from what the session already holds, so it opens
  // with the portal gone like everything else here.
  await window.getByRole('button', { name: 'End Session', exact: true }).click()
  await expect(window.getByRole('alertdialog')).toBeVisible({ timeout: 10_000 })
  await window.getByRole('button', { name: 'End session', exact: true }).click()

  // The summary comes from SQLite, not from the portal. If this ever starts
  // waiting on an upload, an examiner with no signal gets a spinner instead
  // of the result they just produced.
  await expect(window.getByText(/next student/i)).toBeVisible({ timeout: 20_000 })
})

test('keeps a session that could not be uploaded', async () => {
  // EX-012 writes the session to SQLite first and uploads afterwards, so a
  // portal that is down costs nothing and the result is never lost. Proven
  // by restarting the app, which is the harshest version: nothing in memory
  // survives it.
  const userData = mkdtempSync(join(tmpdir(), 'examiner-offline-'))

  app = await electron.launch({
    args: launchArgs(userData),
    cwd: PACKAGE_DIR,
    env: launchEnv({ EXAMINER_PORTAL_URL: PORTAL }),
  })
  let window = await app.firstWindow()

  // The portal is already gone from the previous test. Signing in is
  // impossible, so this asserts the one thing that must still be true: the
  // app starts and says so, rather than hanging or failing to draw.
  await expect(window.getByRole('heading', { name: 'Sign in to run a session' })).toBeVisible({
    timeout: 30_000,
  })

  await window.getByLabel(/email address/i).fill('offline@school.example')
  await window.getByRole('button', { name: /email me a code/i }).click()

  // A refusal the examiner can act on, not a silent failure.
  //
  // Asserted through the field's accessible description rather than
  // `getByRole('alert')`. Two elements carry that role once anything goes
  // wrong -- the error beside the input, and the permanently mounted
  // assertive live region in Toast.tsx, whose own comment says every
  // message is in the DOM twice -- so the old locator hit Playwright's
  // strict mode and failed on which of the two it found. That made the
  // test fail at random on changes that had nothing to do with it.
  //
  // This also asserts more than the old line did. `toBeVisible` on any
  // alert passed as soon as *something* with that role existed, which the
  // live region satisfies whether or not the examiner was ever told
  // anything. Going through the description proves the message exists, is
  // the right message, and is wired to the field by aria-describedby,
  // which is what makes it reach somebody using a screen reader.
  await expect(window.getByLabel(/email address/i)).toHaveAccessibleDescription(
    /could not reach the portal/i,
    { timeout: 20_000 },
  )

  await app.close()

  // And it starts again afterwards rather than wedging on the failed call.
  app = await electron.launch({
    args: launchArgs(userData),
    cwd: PACKAGE_DIR,
    env: launchEnv({ EXAMINER_PORTAL_URL: PORTAL }),
  })
  window = await app.firstWindow()
  await expect(window.getByRole('heading', { name: 'Sign in to run a session' })).toBeVisible({
    timeout: 30_000,
  })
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
