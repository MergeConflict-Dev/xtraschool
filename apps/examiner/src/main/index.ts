import { join } from 'node:path'

import { app, BrowserWindow, dialog, net } from 'electron'

import type { AuthState } from '../shared/auth'
import { IpcChannel } from '../shared/ipc'
import { createAuthService } from './auth'
import { closeDatabase, openDatabase, SchemaTooNewError, type Database } from './db'
import { ExamService } from './exam'
import { registerIpc } from './ipc'
import { Piper, VOICE } from './tts/piper'
import { installLogging } from './log'
import { SyncService } from './sync'
import { adoptPortal } from './sync/apply'
import { AppStateKey, readText, writeText } from './db/app-state'
import { portalBaseUrl } from './config'
import { APP_ID, identityFor } from '../shared/release'
import { supportsContentProtection, WINDOWS_MIN_BUILD, windowsBuild } from './platform'
import { hardenSession, installNavigationGuards } from './security'
import { primeSecretStorage } from './secrets'
import { startUpdater } from './updater'
import { createStageWindow, stageWindow } from './windows'
import { closeStageWith, CONFIRM_CLOSE } from './closing'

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

// Which app this build is. A staging build is a different app from the
// production one -- same source tree, different backend, installed side by
// side on the same laptop -- and `identityFor` is where that is decided, from
// the version, for the installer and for the app inside it alike. While these
// were two constants the staging installer replaced the production install
// and the app it left behind opened production's database.
//
// Development is neither of the two: named apart so that a developer who is
// also an examiner cannot have a test run write into their real session data.
const identity = app.isPackaged
  ? identityFor(app.getVersion())
  : { appId: APP_ID, productName: 'ExtraSchool Examiner (dev)' }

// Windows uses this to group taskbar entries and to attribute notifications.
// Without it, notifications from a packaged build show as 'electron.app...'.
// It has to match the installer's appId or the shortcut and the running
// window are two different things to the taskbar.
app.setAppUserModelId(identity.appId)

// Decides where app.getPath('userData') points, and therefore where the
// database lives. Set explicitly because the default is app.getName(), which
// in development is the package name and produced
// AppData\Roaming\@extraschool\examiner -- a path derived by accident from a
// scoped npm name.
//
// Must be called before anything reads userData, hence here and not in
// whenReady.
app.setName(identity.productName)

// Immediately after setName, which decides where this writes, and before
// anything that could warn: a logger installed on line 90 cannot record what
// went wrong on line 80, and startup is where the interesting failures are.
// Deliberately outside the single-instance branch, so a build that cannot
// get the lock still leaves a line saying why it exited.
const logging = installLogging({ dir: join(app.getPath('userData'), 'logs') })

// One examiner, one app. A second copy would fight the first over the local
// database and the audio device, and the examiner would have no idea why.
if (!app.requestSingleInstanceLock()) {
  // Said out loud, because from the outside this is indistinguishable from
  // the app failing to start: the process exits in well under a second,
  // having drawn nothing. Found the hard way -- a run that quit 57ms after
  // starting, with a log that recorded only 'started' and 'quit', while a
  // forgotten instance from two hours earlier held the lock.
  logging.write('INFO', 'another copy is already running; this one exits and focuses that window')
  app.quit()
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows()
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  installNavigationGuards()

  // Held for the lifetime of the process so `will-quit` can checkpoint and
  // close it. One connection, main process only — see src/main/db.
  let db: Database | null = null

  /**
   * Says something to every open window.
   *
   * Pushed rather than polled, because the changes the renderer must not
   * miss are the ones it did not ask for: a refresh the portal rejected
   * while sync was running, a sync's progress, an update finishing its
   * download. Finding out at the next render would leave an examiner
   * typing into a stage that is no longer signed in.
   *
   * Destroyed windows are skipped rather than removed: windows come and go
   * (the overlay especially), and a list kept here would be a second,
   * staler copy of one Electron already maintains.
   */
  const broadcast = (channel: IpcChannel, payload: unknown): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload)
    }
  }

  const broadcastAuthState = (state: AuthState): void => {
    broadcast(IpcChannel.authChanged, state)
  }

  app.whenReady().then(
    async () => {
      hardenSession()

      // Before the database and before auth: both read tokens, and the
      // answer this fetches is what they read it through.
      await primeSecretStorage()

      const databasePath = join(app.getPath('userData'), 'examiner.db')
      db = openDatabase({
        file: databasePath,
        onMigrate: (versions) =>
          console.warn(`[db] applied migration(s) ${versions.join(', ')} at ${databasePath}`),
      })

      const auth = createAuthService(broadcastAuthState)
      const exam = new ExamService(db)

      // Before anything reads the word list. A database carrying another
      // portal's words is not a smaller problem than an empty one: the two
      // lists look identical on screen and the wrong word reaches a child.
      if (adoptPortal(db, portalBaseUrl(), new Date().toISOString())) {
        console.warn('[sync] the portal changed; the word list was dropped and will resync')
      }

      const sync = new SyncService({
        db,
        auth,
        userDataDir: app.getPath('userData'),
        // net.fetch, not the global one, for the same reason auth uses it:
        // examiners sit on school networks behind proxies that terminate TLS
        // with a root certificate the administrator installed -- present to
        // Chromium, absent from Node's bundled CA list, where the download
        // fails with an error nobody in the building can act on.
        fetch: (url, init) => net.fetch(url, init),
        now: () => new Date(),
        onProgress: (progress) => broadcast(IpcChannel.syncProgress, progress),
        // A sync landing mid-session cannot change what is being drawn -- the
        // pool is read once when the session starts -- but it can take the
        // disk and the network at the moment the examiner least wants either.
        sessionRunning: () => exam.current() !== null,
        // Both arms of AuthState carry the device: it is this machine's
        // identity, not the session's, and it outlives signing out.
        deviceId: auth.state().device.id,
      })

      // Anything a previous run could not deliver. Fire and forget: a
      // portal that is down must not hold up a window opening, and an
      // examiner about to run a session does not need to know.
      void sync.uploadPending()

      // In a packaged app the voice sits in resources/piper beside the
      // asar; in dev it is the folder the fetch script writes to.
      const piper = new Piper({
        resources: app.isPackaged
          ? join(process.resourcesPath, 'piper')
          : join(import.meta.dirname, '..', '..', 'resources', 'piper'),
        audioDir: sync.audioDir,
      })

      // A new build throws away the recordings the old one made.
      //
      // Belt and braces with `PIPELINE` in the cache key, and deliberately
      // so: the key is exact -- it regenerates only what the audio code
      // actually changed -- but it depends on a human remembering to raise
      // a constant. This does not. If a release ever changes how a word
      // sounds and nobody bumps the number, the words are still correct on
      // every laptop the first time each is asked.
      //
      // The cost is a release that touched nothing about audio still
      // regenerating the cache. That is ~30 ms a word, prefetched by the
      // stage, once per upgrade -- a price worth paying to never ship a
      // fault that the fix cannot reach.
      const builtBy = readText(db, AppStateKey.audioBuiltBy)
      const version = app.getVersion()
      if (builtBy !== version) {
        // Not on a first run: there is nothing to clear, and saying so
        // would be noise in the log of every fresh install.
        if (builtBy !== null) {
          const removed = await piper.clearCache()
          console.warn(`[tts] ${version} replaced ${builtBy}; dropped ${removed} recording(s)`)
        }
        writeText(db, AppStateKey.audioBuiltBy, version, new Date().toISOString())
      }

      if (!piper.available) {
        // Silence here would be a laptop quietly reading British words in
        // an American accent for a whole season. In dev it usually means
        // `pnpm fetch:piper` has not been run; in a packaged build it means
        // extraResources did not ship.
        console.warn(
          '[tts] Piper is not available, so words will be read by the system voice. ' +
            'Run `pnpm --filter @extraschool/examiner fetch:piper` to install it.',
        )
      } else {
        console.warn(`[tts] speaking with ${VOICE}`)
      }

      app.once('will-quit', () => piper.stop())

      registerIpc({ db, databasePath, auth, exam, logging, sync, piper })
      // A native dialog rather than the in-app ConfirmModal: `close` cannot
      // wait for a renderer round trip, and the renderer is the thing being
      // closed. Modal to the stage, so it cannot be lost behind Teams.
      closeStageWith(createStageWindow(), exam, async () => {
        const stage = stageWindow()
        if (!stage) return true
        const { response } = await dialog.showMessageBox(stage, {
          type: 'warning',
          buttons: [CONFIRM_CLOSE.cancel, CONFIRM_CLOSE.confirm],
          defaultId: 0,
          cancelId: 0,
          title: CONFIRM_CLOSE.title,
          message: CONFIRM_CLOSE.title,
          detail: CONFIRM_CLOSE.message,
          noLink: true,
        })
        return response === 1
      })
      startUpdater({
        // The banner is hidden during a session as well, but the renderer
        // is not the authority on what the app may do: this is what
        // actually refuses, because this is what would quit.
        sessionRunning: () => exam.current() !== null,
        onDownloaded: (update) => broadcast(IpcChannel.updateDownloaded, update),
      })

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
      if (err instanceof SchemaTooNewError) {
        // Downgrade. Worth its own message: "failed to start" would send
        // someone looking for a corrupt file rather than an older install.
        console.error(`[main] ${err.message}`)
      } else {
        console.error('[main] failed to start', err)
      }
      app.quit()
    },
  )

  app.on('window-all-closed', () => {
    app.quit()
  })

  // will-quit, not window-all-closed: the window can close while a session
  // upload is still finishing, and the database has to outlive it.
  app.on('will-quit', () => {
    if (!db) return
    closeDatabase(db)
    db = null
  })
}
