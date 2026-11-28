/**
 * An update that is downloaded and waiting to be installed.
 *
 * Updates already install by themselves when the app quits, and that stays
 * the normal path. What this adds is a way to *say so* -- an examiner who
 * has five minutes between children can get it over with rather than
 * discovering a relaunch at the worst moment, and one who has not can
 * ignore it knowing the install happens anyway.
 *
 * Nothing here imports `electron`: the renderer compiles this file too.
 */

export interface UpdateReady {
  /** The version waiting, e.g. '0.1.7'. Shown, so it is the real one. */
  version: string
  /** ISO 8601, when the download finished. */
  readyAt: string
}

/**
 * Why an install was refused.
 *
 * `session-running` is the one that matters. The rest are the ordinary
 * "nothing to do" cases, kept apart so the renderer can tell a refusal
 * from a no-op.
 */
export type InstallRefusal = 'nothing-to-install' | 'session-running'

export type InstallResult = { ok: true } | { ok: false; reason: InstallRefusal }

/**
 * Whether an update may be installed right now.
 *
 * Installing quits the app. An examiner is in front of a room of children,
 * and an update that relaunches mid-round would be the worst bug this
 * product could have -- so a running session refuses, in the main process,
 * whatever the renderer believes. The banner is hidden during a session
 * too, but the renderer is not the authority on what the app may do; the
 * same reason `advanceLevel` guards itself rather than trusting the stage
 * to hide its button.
 *
 * Pure, and in shared/, so the rule can be tested without Electron.
 */
export function canInstall(update: UpdateReady | null, sessionRunning: boolean): InstallResult {
  if (update === null) return { ok: false, reason: 'nothing-to-install' }
  if (sessionRunning) return { ok: false, reason: 'session-running' }
  return { ok: true }
}

/** What the examiner is told when an install is refused. */
export function refusalMessage(reason: InstallRefusal): string {
  switch (reason) {
    case 'session-running':
      return 'Not while a session is running. Finish with this student first — the update installs by itself when you close the app.'
    case 'nothing-to-install':
      return 'There is no update waiting to install.'
  }
}
