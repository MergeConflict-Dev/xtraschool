import { ipcMain } from 'electron'

import { IpcChannel, type StorageStatus } from '../shared/ipc'
import { type Database } from './db'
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
}

function count(db: Database, sql: string): number {
  const row = db.prepare(sql).get() as { n: number } | undefined
  return row?.n ?? 0
}

export function registerIpc({ db, databasePath }: IpcContext): void {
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
}
