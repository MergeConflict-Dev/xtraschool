import os from 'node:os'
import { app } from 'electron'

import type { AppInfo } from '../shared/ipc'

/**
 * Windows 10 version 2004. Below this, SetWindowDisplayAffinity does not
 * recognise WDA_EXCLUDEFROMCAPTURE (0x11) but still honours the WDA_MONITOR
 * bit (0x01) inside it, so the call returns TRUE and the overlay captures as
 * a black rectangle instead of vanishing.
 *
 * That failure is silent and invisible to the examiner: the word is not
 * leaked, but a black box sits over the students' view of the stage and the
 * app looks broken. EX-017 refuses to start a session below this number
 * rather than warning, because a warning during a live round is a warning
 * nobody reads.
 */
export const WINDOWS_MIN_BUILD = 19041

/** `os.release()` is '10.0.26200' on Windows; the build is the third part. */
export function windowsBuild(): number {
  if (process.platform !== 'win32') return 0
  const parts = os.release().split('.')
  return Number(parts[2] ?? 0) || 0
}

export function supportsContentProtection(): boolean {
  return process.platform === 'win32' && windowsBuild() >= WINDOWS_MIN_BUILD
}

export function appInfo(): AppInfo {
  return {
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
    release: os.release(),
    build: windowsBuild(),
    supportsContentProtection: supportsContentProtection(),
  }
}
