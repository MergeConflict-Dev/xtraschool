import { ipcMain } from 'electron'

import type { Level, Scope, SessionSetup } from '../shared/exam'
import { IpcChannel, type StorageStatus } from '../shared/ipc'
import type { AuthService } from './auth'
import { type Database } from './db'
import type { ExamService } from './exam'
import { SCHEMA_VERSION } from './db/migrations'
import { appInfo } from './platform'
import { hasStoredToken, isSecretStorageAvailable } from './secrets'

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
}

const SCOPES: readonly Scope[] = ['national', 'state', 'both']

/**
 * The setup, sanitised. The renderer is typed, but these channels are
 * reachable by anything running in it, and a scope that is not one of three
 * strings would reach the SQL as a parameter nobody checked.
 */
function readSetup(value: unknown): SessionSetup {
  const raw = (value ?? {}) as Partial<Record<keyof SessionSetup, unknown>>
  const scope = SCOPES.find((s) => s === raw.scope) ?? 'both'
  const startLevel: Level = raw.startLevel === 2 ? 2 : 1
  return { scope, startLevel }
}

function count(db: Database, sql: string): number {
  const row = db.prepare(sql).get() as { n: number } | undefined
  return row?.n ?? 0
}

export function registerIpc({ db, databasePath, auth, exam }: IpcContext): void {
  ipcMain.handle(IpcChannel.appInfo, () => appInfo())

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

  ipcMain.handle(IpcChannel.examCounts, () => exam.counts())
  ipcMain.handle(IpcChannel.examSession, () => exam.current())
  ipcMain.handle(IpcChannel.examStart, (_event, setup: unknown) => exam.start(readSetup(setup)))
  ipcMain.handle(IpcChannel.examPlay, () => exam.play())
  ipcMain.handle(IpcChannel.examNext, () => exam.next())
  ipcMain.handle(IpcChannel.examSwitchLevel, () => exam.switchLevel())
  ipcMain.handle(IpcChannel.examEnd, () => exam.end())
}
