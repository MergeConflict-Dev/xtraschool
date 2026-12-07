import { contextBridge, ipcRenderer } from 'electron'

import type { AuthResult, AuthState, CodeSent, SignedOut } from '../shared/auth'
import type {
  ClassChoice,
  ExamResult,
  PoolCounts,
  SessionSetup,
  SessionSummary,
  SessionView,
} from '../shared/exam'
import type {
  SyncAvailability,
  SyncOutcome,
  SyncProgress,
  SyncState,
  UploadState,
} from '../shared/sync'
import type { DisplaySummary, OverlayCard, OverlayState } from '../shared/overlay'
import type { InstallResult, UpdateReady } from '../shared/update'
import type { Voice } from '../shared/voice'
import {
  IpcChannel,
  type AppInfo,
  type ExaminerApi,
  type LogExport,
  type LogInfo,
  type StorageStatus,
} from '../shared/ipc'

/**
 * The only bridge between the renderer and the operating system.
 *
 * What is exposed here is the complete list of things the renderer can do
 * outside its own tab. `ipcRenderer` itself is deliberately not among them:
 * handing it over would let any script that gets into the renderer call every
 * channel the main process has ever registered, which is the whole of the
 * attack surface rather than this one function.
 *
 * Runs sandboxed, so this file may import `electron` and nothing else — no
 * node builtins, no filesystem. Any new capability goes through a named
 * function here and a handler in main/ipc.ts, never through a generic
 * `invoke(channel, ...args)` escape hatch.
 */

const api: ExaminerApi = {
  getAppInfo: () => ipcRenderer.invoke(IpcChannel.appInfo) as Promise<AppInfo>,
  getStorageStatus: () => ipcRenderer.invoke(IpcChannel.storageStatus) as Promise<StorageStatus>,

  getWordAudio: (wordId, voice) =>
    ipcRenderer.invoke(IpcChannel.audioGet, wordId, voice) as Promise<{
      bytes: Uint8Array
      hash: string
      voice: Voice
      fellBack?: boolean
    } | null>,

  sayPhrase: (text) =>
    ipcRenderer.invoke(IpcChannel.audioSay, text) as Promise<{
      bytes: Uint8Array
      hash: string
    } | null>,

  resetAudio: () => ipcRenderer.invoke(IpcChannel.audioReset) as Promise<number>,

  getVoice: () => ipcRenderer.invoke(IpcChannel.voiceGet) as Promise<Voice>,
  setVoice: (voice) => ipcRenderer.invoke(IpcChannel.voiceSet, voice) as Promise<Voice>,

  getSyncState: () => ipcRenderer.invoke(IpcChannel.syncState) as Promise<SyncState>,
  syncNow: () => ipcRenderer.invoke(IpcChannel.syncNow) as Promise<SyncOutcome>,
  checkForUpdates: () =>
    ipcRenderer.invoke(IpcChannel.syncCheck) as Promise<SyncAvailability | null>,

  onSyncProgress: (listener) => {
    // The event object is dropped rather than passed on; it carries
    // `sender`, which is a live IpcRenderer handle.
    const handler = (_event: unknown, progress: SyncProgress) => {
      listener(progress)
    }
    ipcRenderer.on(IpcChannel.syncProgress, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannel.syncProgress, handler)
    }
  },

  uploadSession: (sessionId) =>
    ipcRenderer.invoke(IpcChannel.sessionUpload, sessionId) as Promise<SyncOutcome>,
  getUploadState: (sessionId) =>
    ipcRenderer.invoke(IpcChannel.sessionUploadState, sessionId) as Promise<UploadState | null>,

  getUpdateReady: () => ipcRenderer.invoke(IpcChannel.updateReady) as Promise<UpdateReady | null>,
  installUpdate: () => ipcRenderer.invoke(IpcChannel.updateInstall) as Promise<InstallResult>,

  onUpdateDownloaded: (listener) => {
    // The event object is dropped rather than passed on; it carries
    // `sender`, which is a live IpcRenderer handle.
    const handler = (_event: unknown, update: UpdateReady) => {
      listener(update)
    }
    ipcRenderer.on(IpcChannel.updateDownloaded, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannel.updateDownloaded, handler)
    }
  },

  getLogInfo: () => ipcRenderer.invoke(IpcChannel.logsInfo) as Promise<LogInfo>,
  exportLogs: () => ipcRenderer.invoke(IpcChannel.logsExport) as Promise<LogExport>,
  openLogsFolder: () => ipcRenderer.invoke(IpcChannel.logsOpenFolder) as Promise<void>,
  reportRendererError: (message, stack) =>
    ipcRenderer.invoke(IpcChannel.logsRendererError, message, stack) as Promise<void>,

  getAuthState: () => ipcRenderer.invoke(IpcChannel.authState) as Promise<AuthState>,
  requestCode: (email) =>
    ipcRenderer.invoke(IpcChannel.authRequestCode, email) as Promise<AuthResult<CodeSent>>,
  verifyCode: (email, code) =>
    ipcRenderer.invoke(IpcChannel.authVerifyCode, email, code) as Promise<AuthResult<AuthState>>,
  signOut: (everywhere) =>
    ipcRenderer.invoke(IpcChannel.authSignOut, everywhere) as Promise<AuthResult<SignedOut>>,

  onAuthChanged: (listener) => {
    // The event object is dropped rather than passed on. It carries `sender`,
    // which is a live IpcRenderer handle -- exposing it through the bridge
    // would hand the renderer the generic `send` this file exists to withhold.
    const handler = (_event: unknown, state: AuthState) => {
      listener(state)
    }
    ipcRenderer.on(IpcChannel.authChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannel.authChanged, handler)
    }
  },

  getPoolCounts: (choice?: ClassChoice | null) =>
    ipcRenderer.invoke(IpcChannel.examCounts, choice) as Promise<PoolCounts>,
  // send, not invoke: a drag fires these at pointer rate and nothing waits
  // on an answer. An awaited round trip per move makes the card lag behind.
  beginOverlayDrag: () => ipcRenderer.send(IpcChannel.overlayDragBegin),
  dragOverlay: (dx: number, dy: number) => ipcRenderer.send(IpcChannel.overlayDragMove, dx, dy),
  endOverlayDrag: () => ipcRenderer.send(IpcChannel.overlayDragEnd),
  beginOverlayResize: (corner) => ipcRenderer.send(IpcChannel.overlayResizeBegin, corner),
  resizeOverlay: (dx: number, dy: number) => ipcRenderer.send(IpcChannel.overlayResizeMove, dx, dy),
  endOverlayResize: () => ipcRenderer.send(IpcChannel.overlayResizeEnd),
  getAllowedScopes: () => ipcRenderer.invoke(IpcChannel.allowedScopes),
  hasSeenChecklist: () => ipcRenderer.invoke(IpcChannel.checklistSeen) as Promise<boolean>,
  acknowledgeChecklist: () => ipcRenderer.invoke(IpcChannel.checklistAcknowledge) as Promise<void>,
  getSession: () => ipcRenderer.invoke(IpcChannel.examSession) as Promise<SessionView | null>,
  startSession: (setup: SessionSetup) =>
    ipcRenderer.invoke(IpcChannel.examStart, setup) as Promise<ExamResult<SessionView>>,
  playWord: () => ipcRenderer.invoke(IpcChannel.examPlay) as Promise<ExamResult<SessionView>>,
  nextWord: () => ipcRenderer.invoke(IpcChannel.examNext) as Promise<ExamResult<SessionView>>,
  advanceLevel: () =>
    ipcRenderer.invoke(IpcChannel.examAdvanceLevel) as Promise<ExamResult<SessionView>>,
  endSession: () => ipcRenderer.invoke(IpcChannel.examEnd) as Promise<ExamResult<SessionSummary>>,

  // --- the examiner overlay (EX-010)

  getOverlayState: () => ipcRenderer.invoke(IpcChannel.overlayState) as Promise<OverlayState>,

  listDisplays: () => ipcRenderer.invoke(IpcChannel.overlayDisplays) as Promise<DisplaySummary[]>,

  moveOverlay: (displayId) =>
    ipcRenderer.invoke(IpcChannel.overlayMove, displayId) as Promise<OverlayState>,

  onOverlayChanged: (listener) => {
    const handler = (_event: unknown, state: OverlayState) => {
      listener(state)
    }
    ipcRenderer.on(IpcChannel.overlayChanged, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannel.overlayChanged, handler)
    }
  },

  onOverlayCard: (listener) => {
    const handler = (_event: unknown, card: OverlayCard) => {
      listener(card)
    }
    ipcRenderer.on(IpcChannel.overlayCard, handler)
    return () => {
      ipcRenderer.removeListener(IpcChannel.overlayCard, handler)
    }
  },
}

contextBridge.exposeInMainWorld('examiner', api)
