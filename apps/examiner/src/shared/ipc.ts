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
import type { ExamResult, PoolCounts, SessionSetup, SessionSummary, SessionView } from './exam'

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

/** Channel names. Values are namespaced so a typo shows up in the logs as a
 *  channel nobody handles rather than a silent no-op. */
export const IpcChannel = {
  appInfo: 'app:info',
  storageStatus: 'storage:status',
  authState: 'auth:state',
  authRequestCode: 'auth:request-code',
  authVerifyCode: 'auth:verify-code',
  authSignOut: 'auth:sign-out',
  /** main -> renderer. The only channel that is pushed rather than invoked. */
  authChanged: 'auth:changed',

  examCounts: 'exam:counts',
  examSession: 'exam:session',
  examStart: 'exam:start',
  examPlay: 'exam:play',
  examNext: 'exam:next',
  examSwitchLevel: 'exam:switch-level',
  examEnd: 'exam:end',
} as const

export type IpcChannel = (typeof IpcChannel)[keyof typeof IpcChannel]

/** The surface the preload hangs on `window.examiner`. Every member returns a
 *  promise: it is a process hop, and pretending otherwise invites code that
 *  assumes it is cheap. */
export interface ExaminerApi {
  getAppInfo: () => Promise<AppInfo>
  getStorageStatus: () => Promise<StorageStatus>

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
  getPoolCounts: () => Promise<PoolCounts>
  getSession: () => Promise<SessionView | null>
  startSession: (setup: SessionSetup) => Promise<ExamResult<SessionView>>
  playWord: () => Promise<ExamResult<SessionView>>
  nextWord: () => Promise<ExamResult<SessionView>>
  switchLevel: () => Promise<ExamResult<SessionView>>
  endSession: () => Promise<ExamResult<SessionSummary>>
}

declare global {
  interface Window {
    readonly examiner: ExaminerApi
  }
}
