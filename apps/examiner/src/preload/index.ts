import { contextBridge, ipcRenderer } from 'electron'

import { IpcChannel, type AppInfo, type ExaminerApi, type StorageStatus } from '../shared/ipc'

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
}

contextBridge.exposeInMainWorld('examiner', api)
