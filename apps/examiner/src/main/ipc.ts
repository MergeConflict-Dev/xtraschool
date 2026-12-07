import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { app, dialog, ipcMain, shell } from 'electron'

import { AppStateKey, readFlag, writeFlag, readText, writeText } from './db/app-state'
import type { Piper } from './tts/piper'
import { readOrSpeak, speakPhrase } from './tts/speak'
import { allowedScopes } from './settings'
import { isClassChoice, SCOPES } from '../shared/exam'
import type { ClassChoice, ExamResult, Level, SessionSetup, SessionView } from '../shared/exam'
import { IpcChannel, type LogExport, type LogInfo, type StorageStatus } from '../shared/ipc'
import type { AuthService } from './auth'
import { type Database } from './db'
import type { ExamService } from './exam'
import type { SyncService } from './sync'
import { pendingUploads, uploadState } from './sync/sessions'
import { SCHEMA_VERSION } from './db/migrations'
import type { Logging } from './log'
import { report } from './log'
import { appInfo, supportsContentProtection } from './platform'
import { stageWindow } from './windows'
import {
  beginOverlayDrag,
  closeOverlay,
  noteFallbackVoice,
  beginOverlayResize,
  dragOverlayBy,
  endOverlayResize,
  resizeOverlayBy,
  endOverlayDrag,
  listDisplays,
  moveOverlayToDisplay,
  openOverlay,
  overlayState,
  pushCard,
} from './overlay'
import { installUpdate, updateReady } from './updater'
import { hasStoredToken, isSecretStorageAvailable } from './secrets'
import { asOfferedVoice, asVoice } from '../shared/voice'

/**
 * Every handler the renderer can reach, registered in one place.
 *
 * `handle`, never `on` with a reply channel: invoke/handle carries errors back
 * to the caller's promise, where a send/reply pair drops them into a log the
 * renderer never sees.
 */

export interface IpcContext {
  readonly db: Database
  readonly databasePath: string
  readonly auth: AuthService
  readonly exam: ExamService
  readonly logging: Logging
  readonly sync: SyncService
  readonly piper: Piper
}

/**
 * The setup, sanitised. The renderer is typed, but these channels are
 * reachable by anything running in it, and a scope that is not one of the
 * two strings would reach the SQL as a parameter nobody checked.
 *
 * The fallback is 'state', which is also the setup screen's default. It is
 * reached only by a caller that sent something invalid, and of the two it
 * is the one whose pool is never empty -- every Round 1 word is a state
 * word.
 */
function readSetup(value: unknown): SessionSetup {
  const raw = (value ?? {}) as Partial<Record<keyof SessionSetup, unknown>>
  const scope = SCOPES.find((s) => s === raw.scope) ?? 'state'
  const startLevel: Level = raw.startLevel === 2 ? 2 : 1
  // Checked rather than trusted. This crosses the contextBridge, and an
  // unknown choice would reach the pool query as-is.
  const classChoice: ClassChoice = isClassChoice(raw.classChoice) ? raw.classChoice : '1'
  // Round 1's length is not read from here at all. It used to be, clamped
  // to a range, which made the one number that decides when the contest
  // changes round something the renderer could send. It is now
  // DEFAULT_WORDS_PER_LEVEL and nothing else, applied where the session is
  // built -- so a caller on this channel cannot set it whatever it sends.
  return { scope, startLevel, classChoice }
}

function count(db: Database, sql: string): number {
  const row = db.prepare(sql).get() as { n: number } | undefined
  return row?.n ?? 0
}

/** `extraschool-logs-2026-11-10-1432.txt` — sortable, and obvious in a
 *  Downloads folder a week later. */
function bundleName(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `extraschool-logs-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}.txt`
  )
}

/**
 * Keeps the examiner's card in step with the session (EX-010).
 *
 * Wrapped around the handlers rather than pushed from inside ExamService:
 * the engine is pure and tested without Electron, and giving it a window to
 * talk to would drag BrowserWindow into its test suite.
 */
function withCard(result: ExamResult<SessionView>): ExamResult<SessionView> {
  if (result.ok) pushCard(result.value)
  return result
}

/** Tells the stage where the card is, so it can say so. */
function announceOverlay(): void {
  const stage = stageWindow()
  if (stage) stage.webContents.send(IpcChannel.overlayChanged, overlayState())
}

export function registerIpc({
  db,
  databasePath,
  auth,
  exam,
  logging,
  sync,
  piper,
}: IpcContext): void {
  ipcMain.handle(IpcChannel.appInfo, () => appInfo())

  // --- the session upload (EX-012)
  ipcMain.handle(IpcChannel.sessionUpload, (_event, id: unknown) =>
    typeof id === 'string'
      ? sync.uploadSessionById(id)
      : { ok: false as const, reason: 'portal_error' as const },
  )

  ipcMain.handle(IpcChannel.sessionUploadState, (_event, id: unknown) => {
    if (typeof id !== 'string') return null
    const state = uploadState(db, id)
    if (state === null) return null
    // The backlog excludes this session, so the screen can say 'and 2
    // others waiting' without counting the one it is showing.
    const others = pendingUploads(db).filter((other) => other !== id).length
    return { ...state, pending: others }
  })

  // --- cached audio (EX-011)
  // Reads the cache, and speaks the word into it if it is not there yet.
  // The renderer already calls this for the word on screen and, through
  // `preload`, for the next one -- so prefetching the next word's audio is
  // the prefetch that already existed, now warming a synthesis instead of a
  // download.
  ipcMain.handle(IpcChannel.audioGet, async (_event, wordId: unknown, voice: unknown) => {
    if (typeof wordId !== 'string') return null
    const spoken = await readOrSpeak(db, piper, sync.audioDir, wordId, asVoice(voice))
    // Told to the examiner's card, not to the stage. Which voice read a word
    // is something the examiner may have to explain afterwards; it is not
    // something the room needs on screen while the child is spelling.
    noteFallbackVoice(wordId, spoken?.fellBack === true)
    return spoken
  })

  // The pre-flight's sound check. It cannot go through audio:get, which
  // takes a word id and looks it up: there is no row for a phrase that
  // belongs to no word, so that call could only ever return null.
  ipcMain.handle(IpcChannel.audioSay, async (_event, text: unknown) =>
    speakPhrase(piper, sync.audioDir, text),
  )

  // Refused mid-session for the same reason Sync is: the pool must not
  // change under a child. Here the words would survive and only the
  // recordings would go, but the first word after it would be a synthesis
  // rather than a file, and the moment not to find that out is in a hall.
  // asOfferedVoice, not asVoice: this is a stored preference, and a machine
  // that ran an earlier build has `british` written here. Read back as-is it
  // would come up on a voice the stage no longer offers, with no control
  // left to change it. `audio:get` above still takes either, because the
  // fallback asks for British by name.
  ipcMain.handle(IpcChannel.voiceGet, () => asOfferedVoice(readText(db, AppStateKey.voice)))

  ipcMain.handle(IpcChannel.voiceSet, (_event, value: unknown) => {
    // Narrowed rather than trusted: this ends up deciding what a room full
    // of children hears, and the renderer is not the authority on it. To
    // what the stage offers, so a stale renderer cannot write the hidden
    // voice back in after voiceGet has just rescued it.
    const voice = asOfferedVoice(value)
    writeText(db, AppStateKey.voice, voice, new Date().toISOString())
    return voice
  })

  ipcMain.handle(IpcChannel.audioReset, async () => {
    if (exam.current() !== null) return 0
    return await piper.clearCache()
  })

  // --- sync (EX-004, EX-005)

  ipcMain.handle(IpcChannel.syncState, () => sync.state())
  ipcMain.handle(IpcChannel.syncNow, () => sync.sync())
  ipcMain.handle(IpcChannel.syncCheck, async () => {
    const status = await sync.status()
    if (status === null) return null
    return { hasUpdates: status.has_updates, pending: status.pending }
  })

  // --- app updates (EX-013)

  ipcMain.handle(IpcChannel.updateReady, () => updateReady())
  // No argument: what gets installed is whatever the updater downloaded,
  // and letting the renderer name a version would be letting it ask for
  // one that was never fetched.
  ipcMain.handle(IpcChannel.updateInstall, () => installUpdate())

  // --- diagnostics (EX-014)

  ipcMain.handle(IpcChannel.logsInfo, (): LogInfo => ({
    dir: logging.dir,
    path: logging.path,
    reporting: logging.reporting,
  }))

  ipcMain.handle(IpcChannel.logsExport, async (): Promise<LogExport> => {
    // The storage facts go in the header because they answer the questions
    // support would otherwise ask by email, of somebody standing in a school
    // corridor between students.
    const info = appInfo()
    const bundle = logging.bundle({
      'windows build': info.build,
      'content protect': info.supportsContentProtection,
      'schema version': SCHEMA_VERSION,
      words: count(db, 'SELECT count(*) n FROM words WHERE deleted_at IS NULL'),
      sessions: count(db, 'SELECT count(*) n FROM sessions'),
      'pending uploads': count(
        db,
        'SELECT count(*) n FROM sessions WHERE ended_at IS NOT NULL AND uploaded_at IS NULL',
      ),
      'secure storage': isSecretStorageAvailable(),
      'signed in': hasStoredToken(),
    })

    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Save diagnostic logs',
      defaultPath: join(app.getPath('downloads'), bundleName()),
      filters: [{ name: 'Text', extensions: ['txt'] }],
    })

    if (canceled || !filePath) return { saved: false, reason: 'cancelled' }

    try {
      writeFileSync(filePath, bundle, 'utf8')
      return { saved: true, path: filePath }
    } catch (err) {
      console.warn(`[logs] could not write the bundle: ${String(err)}`)
      return { saved: false, reason: 'failed', detail: String(err) }
    }
  })

  ipcMain.handle(IpcChannel.logsOpenFolder, async (): Promise<void> => {
    // openPath, not openExternal: a folder path is not a URL, and
    // openExternal on one is how a shell command ends up being executed.
    const failure = await shell.openPath(logging.dir)
    if (failure) console.warn(`[logs] could not open ${logging.dir}: ${failure}`)
  })

  ipcMain.handle(IpcChannel.logsRendererError, (_event, message: unknown, stack: unknown): void => {
    const text = typeof message === 'string' ? message : 'renderer error'
    const trace = typeof stack === 'string' ? stack : ''
    logging.write('ERROR', `[renderer] ${text}${trace ? `\n${trace}` : ''}`)

    // Rebuilt as an Error so Sentry groups it by its stack rather than
    // treating every message as a new issue.
    const err = new Error(text)
    if (trace) err.stack = trace
    report('renderer', err)
  })

  ipcMain.handle(IpcChannel.storageStatus, (): StorageStatus => {
    return {
      databasePath,
      schemaVersion: SCHEMA_VERSION,
      words: count(db, 'SELECT count(*) n FROM words WHERE deleted_at IS NULL'),
      sessions: count(db, 'SELECT count(*) n FROM sessions'),
      pendingUploads: count(
        db,
        'SELECT count(*) n FROM sessions WHERE ended_at IS NOT NULL AND uploaded_at IS NULL',
      ),
      secureStorageAvailable: isSecretStorageAvailable(),
      hasStoredToken: hasStoredToken(),
    }
  })

  // Arguments are coerced rather than trusted. The renderer is typed, but
  // these channels are reachable by anything running in it, and a String()
  // costs nothing next to the alternative of an object arriving where a
  // string was expected and surfacing three frames into the service.
  ipcMain.handle(IpcChannel.authState, () => auth.state())

  ipcMain.handle(IpcChannel.authRequestCode, (_event, email: unknown) =>
    auth.requestCode(typeof email === 'string' ? email : ''),
  )

  ipcMain.handle(IpcChannel.authVerifyCode, (_event, email: unknown, code: unknown) =>
    auth.verifyCode(typeof email === 'string' ? email : '', typeof code === 'string' ? code : ''),
  )

  ipcMain.handle(IpcChannel.authSignOut, (_event, everywhere: unknown) =>
    auth.signOut(everywhere === true),
  )

  ipcMain.on(IpcChannel.overlayDragBegin, () => beginOverlayDrag())
  ipcMain.on(IpcChannel.overlayDragMove, (_event, dx: unknown, dy: unknown) => {
    // Numbers only. These cross the contextBridge and go straight into a
    // window position.
    if (
      typeof dx === 'number' &&
      typeof dy === 'number' &&
      Number.isFinite(dx) &&
      Number.isFinite(dy)
    ) {
      dragOverlayBy(dx, dy)
    }
  })
  ipcMain.on(IpcChannel.overlayDragEnd, () => endOverlayDrag())

  ipcMain.on(IpcChannel.overlayResizeBegin, (_event, corner: unknown) => {
    // One of four strings, checked rather than trusted: it decides which
    // way the window grows and which edge stays put.
    if (corner === 'nw' || corner === 'ne' || corner === 'se' || corner === 'sw') {
      beginOverlayResize(corner)
    }
  })
  ipcMain.on(IpcChannel.overlayResizeMove, (_event, dx: unknown, dy: unknown) => {
    if (
      typeof dx === 'number' &&
      typeof dy === 'number' &&
      Number.isFinite(dx) &&
      Number.isFinite(dy)
    ) {
      resizeOverlayBy(dx, dy)
    }
  })
  ipcMain.on(IpcChannel.overlayResizeEnd, () => endOverlayResize())

  // Asked before the setup screen and before every next student, so the
  // examiner is never offered a contest the portal has turned off. Never
  // rejects: see main/settings.ts for what a failed fetch does.
  //
  // Bound, not wrapped. `(path) => auth.authed(path)` type-checks -- a
  // function may take fewer arguments than the type it satisfies -- and
  // silently drops the `{ method: 'GET' }` settings.ts passes, so the
  // request leaves as a POST, comes back 405, and reads here as a portal
  // that cannot be reached. Every laptop then offers both contests for
  // ever and says the portal could not be checked. Found by running it.
  ipcMain.handle(IpcChannel.allowedScopes, () =>
    allowedScopes({ db, authed: auth.authed.bind(auth) }),
  )

  ipcMain.handle(IpcChannel.checklistSeen, () => readFlag(db, AppStateKey.shareChecklistSeen))

  ipcMain.handle(IpcChannel.checklistAcknowledge, () => {
    writeFlag(db, AppStateKey.shareChecklistSeen, true, new Date().toISOString())
  })

  ipcMain.handle(IpcChannel.examCounts, (_event, raw: unknown) => {
    // Null is "every class", which is what the home screen's total is.
    return exam.counts(isClassChoice(raw) ? raw : null)
  })
  ipcMain.handle(IpcChannel.examSession, () => exam.current())
  ipcMain.handle(IpcChannel.examStart, (_event, setup: unknown) => {
    // EX-017's refusal, enforced here rather than only on the screen that
    // shows it. The pre-flight card can be skipped by anything that reaches
    // this channel, and "the UI does not offer it" is not a guarantee when
    // the consequence is a black rectangle over the stage that the examiner
    // cannot see and a room of children can.
    if (process.platform === 'win32' && !supportsContentProtection()) {
      return {
        ok: false as const,
        error: {
          code: 'unsafe_display' as const,
          message:
            "This computer can't hide the examiner card. Windows needs the May 2020 update " +
            'or later; on this version the card would show as a black box to everyone watching.',
        },
      }
    }
    const result = exam.start(readSetup(setup))
    if (result.ok) {
      openOverlay(stageWindow())
      pushCard(result.value)
      announceOverlay()
    }
    return result
  })
  ipcMain.handle(IpcChannel.examPlay, () => withCard(exam.play()))
  ipcMain.handle(IpcChannel.examNext, () => withCard(exam.next()))
  ipcMain.handle(IpcChannel.examAdvanceLevel, () => withCard(exam.advanceLevel()))
  ipcMain.handle(IpcChannel.examEnd, () => {
    const result = exam.end()
    // The card goes with the session. A window left open after the summary
    // is a window showing the last child's word, on top of everything, until
    // somebody notices.
    closeOverlay()
    announceOverlay()
    return result
  })

  // --- the examiner overlay (EX-010)

  ipcMain.handle(IpcChannel.overlayState, () => overlayState())

  ipcMain.handle(IpcChannel.overlayDisplays, () => listDisplays(stageWindow()))

  ipcMain.handle(IpcChannel.overlayMove, (_event, displayId: unknown) => {
    if (typeof displayId !== 'number') return overlayState()
    const state = moveOverlayToDisplay(displayId)
    announceOverlay()
    return state
  })
}
