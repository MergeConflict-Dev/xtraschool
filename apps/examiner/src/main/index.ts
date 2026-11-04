import { app, BrowserWindow } from 'electron'

import { registerIpc } from './ipc'
import { supportsContentProtection, WINDOWS_MIN_BUILD, windowsBuild } from './platform'
import { hardenSession, installNavigationGuards } from './security'
import { startUpdater } from './updater'
import { createStageWindow } from './windows'

/**
 * Main process entry point.
 *
 * Order matters here more than it looks. enableSandbox and the navigation
 * guards have to be in place before any window exists, because a guard
 * installed after the thing it guards has already loaded is decoration.
 */

// Must be called before app is ready. Forces every renderer into a sandbox
// rather than relying on each BrowserWindow to ask for one.
app.enableSandbox()

// Windows uses this to group taskbar entries and to attribute notifications.
// Without it, notifications from a packaged build show as 'electron.app...'.
app.setAppUserModelId('in.mergeconflict.extraschool.examiner')

// One examiner, one app. A second copy would fight the first over the local
// database and the audio device, and the examiner would have no idea why.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows()
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  installNavigationGuards()

  app.whenReady().then(
    () => {
      hardenSession()
      registerIpc()
      createStageWindow()
      startUpdater()

      if (process.platform === 'win32' && !supportsContentProtection()) {
        // EX-017 turns this into a refusal to start a session. Logged from
        // EX-001 so the condition is visible in crash reports from the first
        // build, rather than appearing for the first time in week 11.
        console.warn(
          `[platform] Windows build ${windowsBuild()} is below ${WINDOWS_MIN_BUILD}: ` +
            'the examiner overlay will capture as a black rectangle, not disappear',
        )
      }

      // macOS convention, harmless here. Kept because the dev machine is not
      // necessarily the target machine.
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createStageWindow()
      })
    },
    (err: unknown) => {
      console.error('[main] failed to start', err)
      app.quit()
    },
  )

  app.on('window-all-closed', () => {
    app.quit()
  })
}
