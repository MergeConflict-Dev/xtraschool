/**
 * The contract between main and renderer.
 *
 * One file, imported by both sides, so a channel cannot be renamed in the
 * main process without the renderer failing to compile. Without this the
 * boundary is a pair of string literals that agree by luck.
 *
 * Nothing here may import from `electron`: the renderer compiles this file
 * too, and it has no access to that module.
 */

import type { AuthResult, AuthState, CodeSent, SignedOut } from './auth'
import type {
  ClassChoice,
  ExamResult,
  PoolCounts,
  SessionSetup,
  SessionSummary,
  SessionView,
} from './exam'
import type { DisplaySummary, OverlayCard, OverlayCorner, OverlayState } from './overlay'
import type { AllowedScopes } from './settings'
import type { SyncAvailability, SyncOutcome, SyncProgress, SyncState, UploadState } from './sync'
import type { InstallResult, UpdateReady } from './update'
import type { Voice } from './voice'

/** What the app knows about itself. Rendered in the About panel, and sent
 *  with crash reports so a bug can be tied to a build and a Windows version. */
export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  platform: NodeJS.Platform
  /** e.g. '10.0.26200' */
  release: string
  /** The Windows build number, 0 where it cannot be read. */
  build: number
  /**
   * False below Windows 10 version 2004 (build 19041), where
   * setContentProtection silently degrades to WDA_MONITOR and the examiner
   * overlay captures as a black rectangle instead of disappearing.
   * EX-017 refuses to start a session when this is false.
   */
  supportsContentProtection: boolean
}

/** What the local store looks like right now. Diagnostics only: an examiner
 *  on the phone can read these back, and they answer "did sync run?" and "is
 *  anything waiting to upload?" without a developer present. */
export interface StorageStatus {
  databasePath: string
  schemaVersion: number
  words: number
  sessions: number
  /** Ended, not yet uploaded. The number that matters after a bad venue. */
  pendingUploads: number
  /** False means the OS gave us no encryption key and no token can be kept. */
  secureStorageAvailable: boolean
  hasStoredToken: boolean
}

/** Where the logs are, and whether anything is being transmitted (EX-014).
 *  Shown in the diagnostics card so an examiner on the phone can read the
 *  folder back, and so "is this being sent anywhere?" has a visible answer
 *  rather than a documented one. */
export interface LogInfo {
  /** The folder, for "Open logs folder". */
  dir: string
  /** The current file within it. */
  path: string
  /** True only when a Sentry DSN was configured for this build. */
  reporting: boolean
}

/**
 * The result of saving a log bundle.
 *
 * Cancelled is its own case and not an error. The examiner closed the dialog
 * on purpose, and a toast reading "could not save logs" would be the app
 * telling them something went wrong with a thing they just chose to do.
 */
export type LogExport =
  | { saved: true; path: string }
  | { saved: false; reason: 'cancelled' }
  | { saved: false; reason: 'failed'; detail: string }

/** Channel names. Values are namespaced so a typo shows up in the logs as a
 *  channel nobody handles rather than a silent no-op. */
export const IpcChannel = {
  appInfo: 'app:info',
  storageStatus: 'storage:status',

  // --- cached audio (EX-011)
  audioGet: 'audio:get',
  /** Speak a phrase that is not on the word list (EX-017's pre-flight). */
  audioSay: 'audio:say',
  /** Throw away every recording this machine has made. */
  audioReset: 'audio:reset',
  /** Which voice words are spoken in, read and written. */
  voiceGet: 'voice:get',
  voiceSet: 'voice:set',

  // --- sync (EX-004, EX-005)
  syncState: 'sync:state',
  syncNow: 'sync:now',
  syncCheck: 'sync:check',
  /** main -> renderer, while a sync runs. */
  syncProgress: 'sync:progress',

  // --- session upload (EX-012)
  sessionUpload: 'session:upload',
  sessionUploadState: 'session:upload-state',

  // --- app updates (EX-013)
  /** What is downloaded and waiting, asked for. */
  updateReady: 'update:ready',
  /** main -> renderer, the moment a download finishes. */
  updateDownloaded: 'update:downloaded',
  /** Quit, install, reopen. Refused while a session is running. */
  updateInstall: 'update:install',

  // --- diagnostics (EX-014)
  logsInfo: 'logs:info',
  logsExport: 'logs:export',
  logsOpenFolder: 'logs:open-folder',
  logsRendererError: 'logs:renderer-error',
  authState: 'auth:state',
  authRequestCode: 'auth:request-code',
  authVerifyCode: 'auth:verify-code',
  authSignOut: 'auth:sign-out',
  /** main -> renderer. The only channel that is pushed rather than invoked. */
  authChanged: 'auth:changed',

  examCounts: 'exam:counts',
  /** EX-017: has the examiner already seen the screen-share checklist? */
  checklistSeen: 'app:checklist-seen',
  checklistAcknowledge: 'app:checklist-acknowledge',
  examSession: 'exam:session',
  examStart: 'exam:start',
  examPlay: 'exam:play',
  examNext: 'exam:next',
  examAdvanceLevel: 'exam:advance-level',
  examEnd: 'exam:end',

  // --- the examiner overlay (EX-010). The card the examiner reads from and
  // the shared screen never shows.
  overlayState: 'overlay:state',
  overlayDisplays: 'overlay:displays',
  overlayMove: 'overlay:move',
  overlayDragBegin: 'overlay:drag-begin',
  overlayDragMove: 'overlay:drag-move',
  overlayDragEnd: 'overlay:drag-end',
  /** Which contests the portal allows. Asked, not pushed. */
  allowedScopes: 'settings:allowed-scopes',
  overlayResizeBegin: 'overlay:resize-begin',
  overlayResizeMove: 'overlay:resize-move',
  overlayResizeEnd: 'overlay:resize-end',
  /** main -> overlay renderer. The card's contents, pushed as they change. */
  overlayCard: 'overlay:card',
  /** main -> stage renderer, so the stage can say where the card is. */
  overlayChanged: 'overlay:changed',
} as const

export type IpcChannel = (typeof IpcChannel)[keyof typeof IpcChannel]

/** The surface the preload hangs on `window.examiner`. Every member returns a
 *  promise: it is a process hop, and pretending otherwise invites code that
 *  assumes it is cheap. */
export interface ExaminerApi {
  getAppInfo: () => Promise<AppInfo>
  getStorageStatus: () => Promise<StorageStatus>

  // --- diagnostics (EX-014). There is no upload endpoint to send logs to --
  // nothing in the portal plan owns one -- so "send" means the examiner gets
  // a file they can attach to an email, which is what they were going to be
  // asked for anyway.
  // The renderer cannot read the word list. There was a `listWords`
  // channel here, serving a paged, searchable table on the screen an
  // examiner has open while a laptop faces a room -- a contest's answers
  // one shoulder away from the children sitting it. The screen is gone and
  // so is the channel: a door that is closed but unlocked is still a door.
  // Checking what synced is the portal's job.

  /**
   * The cached MP3 for a word, or null when there is not a usable one.
   *
   * Bytes rather than a path: the renderer has no filesystem, which is
   * the point of the sandbox. Null means fall back to the synthesised
   * voice -- the portal has no recording yet, or the cached file failed
   * its hash and has been dropped so the next sync fetches it again.
   */
  /**
   * A word's audio in the voice asked for, and which voice actually spoke.
   *
   * `voice` can differ from what was asked: an Indian recording that has
   * not reached this machine falls back to Piper for that word alone, and
   * `fellBack` says so, so the stage can show it instead of leaving the
   * examiner to wonder why one word sounded different.
   */
  getWordAudio: (
    wordId: string,
    voice?: Voice,
  ) => Promise<{ bytes: Uint8Array; hash: string; voice: Voice; fellBack?: boolean } | null>
  /**
   * Speak arbitrary text. Only the pre-flight uses this, and only with
   * PREFLIGHT_PHRASE: a word from the list read aloud while the examiner
   * is already sharing is exam content given away.
   */
  sayPhrase: (text: string) => Promise<{ bytes: Uint8Array; hash: string } | null>

  /**
   * Delete every cached recording. Resolves with how many files went.
   *
   * The cache has no other way out. A recording is named for the text it
   * says, so correcting a word in the portal orphans the old file instead
   * of replacing it, and nothing sweeps a .wav. Refused while a session is
   * running, the same as Sync: a word is generated on first use, and the
   * one moment not to discover that is in front of a child.
   */
  resetAudio: () => Promise<number>

  /**
   * The voice words are spoken in, and which one actually spoke the last.
   *
   * The examiner switches on the stage, so this is not a setup choice that
   * can be read once -- it changes between words. It persists, so a
   * laptop keeps its choice between students and across restarts.
   */
  getVoice: () => Promise<Voice>
  setVoice: (voice: Voice) => Promise<Voice>

  // --- sync (EX-004). The engine lives in main, beside the database it
  // writes to; the renderer starts it and watches.
  getSyncState: () => Promise<SyncState>
  syncNow: () => Promise<SyncOutcome>
  /** The 60-second poll (EX-005). Null when it could not be asked, which
   *  is not an error -- a laptop in a school hall is offline most of the
   *  day and a message about it every minute teaches people to ignore
   *  messages. */
  checkForUpdates: () => Promise<SyncAvailability | null>
  onSyncProgress: (listener: (progress: SyncProgress) => void) => () => void

  // --- the session upload (EX-012). Written to SQLite first and sent
  // afterwards, idempotent by the id this machine generated, so a retry
  // after a timeout updates the portal's row rather than recording the
  // child twice.
  uploadSession: (sessionId: string) => Promise<SyncOutcome>
  getUploadState: (sessionId: string) => Promise<UploadState | null>

  // --- app updates (EX-013). The download already happens on its own and
  // installs on quit; these three only let the app say so and let an
  // examiner choose the moment.
  /**
   * The update waiting, or null.
   *
   * Asked as well as pushed, because the download usually finishes before
   * anyone has opened the screen that shows it -- and because a renderer
   * that reloads would otherwise forget an update it had already been
   * told about.
   */
  getUpdateReady: () => Promise<UpdateReady | null>
  /** Fires when a download finishes while the app is open. */
  onUpdateDownloaded: (listener: (update: UpdateReady) => void) => () => void
  /**
   * Quit, install, reopen — now.
   *
   * Refused while a session is running, in main, whatever the renderer
   * shows: this closes the app, and a child is mid-word.
   */
  installUpdate: () => Promise<InstallResult>

  getLogInfo: () => Promise<LogInfo>
  exportLogs: () => Promise<LogExport>
  openLogsFolder: () => Promise<void>
  /**
   * A renderer error, reported through a named function like every other
   * capability here. Sentry's own renderer SDK would do this by injecting a
   * second preload into our sandboxed renderer; one more named channel is a
   * smaller thing to own than a second bridge nobody wrote.
   */
  reportRendererError: (message: string, stack: string | null) => Promise<void>

  // --- auth (EX-003). No token crosses this boundary; see shared/auth.ts.
  getAuthState: () => Promise<AuthState>
  requestCode: (email: string) => Promise<AuthResult<CodeSent>>
  verifyCode: (email: string, code: string) => Promise<AuthResult<AuthState>>
  signOut: (everywhere: boolean) => Promise<AuthResult<SignedOut>>
  /**
   * Fires when the session changes without the renderer asking -- which in
   * practice means a refresh the portal rejected, mid-sync or mid-session.
   * Returns its own unsubscribe, because a screen that mounts twice and
   * subscribes twice will render the sign-out twice.
   */
  onAuthChanged: (listener: (state: AuthState) => void) => () => void

  // --- the exam (EX-008). The engine lives in main, beside the database it
  // writes to as the session happens; the renderer is the stage, not the
  // record. A reload mid-session loses nothing, which is why getSession
  // exists at all.
  getPoolCounts: (choice?: ClassChoice | null) => Promise<PoolCounts>
  /** EX-017. False the first time, true once acknowledged. */
  hasSeenChecklist: () => Promise<boolean>
  acknowledgeChecklist: () => Promise<void>
  getSession: () => Promise<SessionView | null>
  startSession: (setup: SessionSetup) => Promise<ExamResult<SessionView>>
  playWord: () => Promise<ExamResult<SessionView>>
  nextWord: () => Promise<ExamResult<SessionView>>
  /** Level 1 to Level 2. One way: a session never goes back. */
  advanceLevel: () => Promise<ExamResult<SessionView>>
  endSession: () => Promise<ExamResult<SessionSummary>>

  // --- the examiner overlay (EX-010). The stage drives it; the overlay
  // renderer only listens.
  getOverlayState: () => Promise<OverlayState>
  listDisplays: () => Promise<DisplaySummary[]>
  /** Move the card to another display, for an examiner with two screens. */
  moveOverlay: (displayId: number) => Promise<OverlayState>
  /** EX-010 drag. See main/overlay.ts for why this is not CSS. */
  beginOverlayDrag: () => void
  dragOverlay: (dx: number, dy: number) => void
  endOverlayDrag: () => void
  /**
   * EX-010 resize, from a corner grip.
   *
   * By hand for the same reason the drag is, and for one more: the OS
   * sizes a frameless window from every edge, and the whole card is the
   * drag handle -- so an examiner reaching to move it caught an edge and
   * stretched it. main/overlay.ts turns the OS sizing off; these four
   * corners are what is left.
   */
  beginOverlayResize: (corner: OverlayCorner) => void
  resizeOverlay: (dx: number, dy: number) => void
  endOverlayResize: () => void
  onOverlayChanged: (listener: (state: OverlayState) => void) => () => void
  /** Only the overlay window subscribes to this. */
  onOverlayCard: (listener: (card: OverlayCard) => void) => () => void
  /**
   * Which contests this portal allows, asked fresh.
   *
   * Never rejects and never answers with an empty list: a portal that
   * cannot be reached falls back to the last answer it gave, and says so
   * with `stale`. See main/settings.ts.
   */
  getAllowedScopes: () => Promise<AllowedScopes>
}

declare global {
  interface Window {
    readonly examiner: ExaminerApi
  }
}
