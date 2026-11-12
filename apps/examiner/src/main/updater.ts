import { app } from 'electron'

// electron-updater is CommonJS. A named import works through Node's CJS
// interop until it does not — the lexer gives up on re-exported bindings —
// and the failure is at runtime, in a packaged build, on someone else's
// machine. Default import then destructure is the form that cannot break.
import electronUpdater from 'electron-updater'

import { channelFor } from '../shared/release'

const { autoUpdater } = electronUpdater

/**
 * Updates come from GitHub Releases; see electron-builder.yml for the feed.
 *
 * Installs happen on quit, never while the app is running. An examiner is in
 * front of a room of children, and an update that relaunches the app
 * mid-round would be the worst bug this product could have. `autoDownload`
 * stays on because the download is harmless; it is the install that waits.
 *
 * There is no code-signing certificate, so Windows SmartScreen will warn on
 * first run and examiners click through it. That also means electron-updater
 * cannot verify the downloaded installer's signature against the publisher
 * name — see `verifyUpdateCodeSignature` in electron-builder.yml. EX-013 owns
 * proving the update path end to end against a real release.
 */
export function startUpdater(): void {
  if (!app.isPackaged) {
    console.warn('[updater] skipped: not a packaged build')
    return
  }

  // The channel comes from this build's own version, not from a build flag
  // (EX-013). A flag can be set wrong once, and then every later update of
  // that install is wrong too: a beta would quietly follow the stable feed
  // and update itself out of the beta, which looks like the update system
  // working.
  const channel = channelFor(app.getVersion())
  autoUpdater.channel = channel
  // Without this, electron-updater refuses to move from 1.4.0-beta.2 to
  // 1.4.0-beta.3 at all -- it treats any prerelease as not an update.
  autoUpdater.allowPrerelease = channel !== 'latest'

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('error', (err) => {
    // A failed update check must never surface to the examiner or block
    // launch. Offline venues are the normal case, not the exception.
    console.warn(`[updater] ${err.message}`)
  })

  console.warn(`[updater] ${app.getVersion()} on the ${channel} channel`)

  autoUpdater.on('update-downloaded', (info) => {
    console.warn(`[updater] ${info.version} staged; installs on quit`)
  })

  // Once, at launch. No polling: a session can run for hours and there is
  // nothing to gain from discovering an update halfway through one.
  autoUpdater.checkForUpdates().catch((err: unknown) => {
    console.warn(`[updater] check failed: ${String(err)}`)
  })
}
