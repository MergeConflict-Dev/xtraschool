/**
 * What happens when the examiner closes the stage.
 *
 * Reported from use on 2026-11-23: close the window during a session and
 * the examiner card stays on screen, the app cannot be opened again, and
 * the only way out is Task Manager. Three faults, stacked.
 *
 * 1. The card was only ever closed by *ending* a session -- `closeOverlay`
 *    is called from the examEnd handler and nowhere else -- so closing the
 *    stage left it behind.
 * 2. `window-all-closed` therefore never fired, because the card is a
 *    window. The app never quit.
 * 3. The single-instance lock is held for the life of the process, so the
 *    next launch asked for it, was refused and exited. Clicking the icon
 *    did nothing, with nothing on screen to say why.
 *
 * The card cannot be closed by hand either, and that is deliberate: no
 * frame, not focusable, not in the taskbar, so it never steals focus and
 * never appears in a shared screen. Correct, and it leaves no way out.
 *
 * So the card belongs to the stage. When the stage goes, it goes.
 *
 * The session goes with it too, which is the part that is not just tidying:
 * a session abandoned by closing the window was never written down, so the
 * child's results simply vanished. `end()` records it, and the upload that
 * runs at the next launch finds it.
 */

import type { BrowserWindow } from 'electron'

import { closeOverlay } from './overlay'

export interface Closable {
  /** Non-null while a session is running. */
  current: () => unknown
  end: () => unknown
}

/** What the renderer is asked before the window is allowed to go. */
export const CONFIRM_CLOSE = {
  title: 'End the session and close?',
  message:
    'A session is running. Closing now ends it: the words asked so far are kept and ' +
    'uploaded, but the student cannot carry on.',
  confirm: 'End and close',
  cancel: 'Keep the session open',
} as const

/**
 * Attach the closing policy to a stage window.
 *
 * `ask` is what puts the question to the examiner, and returning true means
 * close. It is a parameter so this can be tested without a dialog, and so
 * the confirmation can move into the window later without touching the
 * rule it guards.
 */
export function closeStageWith(
  stage: BrowserWindow,
  exam: Closable,
  ask: () => Promise<boolean> | boolean = () => true,
): void {
  const running = () => exam.current() !== null

  // Once the examiner has answered, the next close must go through rather
  // than asking again -- `win.close()` re-enters this handler.
  let confirmed = false

  stage.on('close', (event) => {
    if (confirmed || !running()) return

    // A misclick on X during a contest should not bin the session. The
    // event is cancelled first and the window closed again afterwards,
    // because `close` cannot wait for an answer.
    event.preventDefault()
    void (async () => {
      if (await ask()) {
        confirmed = true
        if (!stage.isDestroyed()) stage.close()
      }
    })()
  })

  stage.on('closed', () => {
    // End before the card goes, so the summary is written while the
    // session object is still whole.
    if (running()) {
      try {
        exam.end()
      } catch (error) {
        // A session that cannot be written down is still a session that
        // has to stop. Losing the record is bad; refusing to quit and
        // sending the examiner to Task Manager is worse.
        console.error('[exam] could not record the session on close', error)
      }
    }
    closeOverlay()
  })
}
