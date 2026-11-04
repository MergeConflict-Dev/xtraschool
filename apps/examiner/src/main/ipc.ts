import { ipcMain } from 'electron'

import { IpcChannel } from '../shared/ipc'
import { appInfo } from './platform'

/**
 * Every handler the renderer can reach, registered in one place.
 *
 * `handle`, never `on` with a reply channel: invoke/handle carries errors back
 * to the caller's promise, where a send/reply pair drops them into a log the
 * renderer never sees.
 */
export function registerIpc(): void {
  ipcMain.handle(IpcChannel.appInfo, () => appInfo())
}
