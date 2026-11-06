import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname, release, type as osType } from 'node:os'
import { dirname, join } from 'node:path'

import type { Device } from '../../shared/auth'

/**
 * This installation's identity in the portal's device list.
 *
 * Generated here rather than allocated by the portal, so that signing out and
 * back in updates one row instead of adding a second. An organiser looking at
 * "name, OS, last seen" to decide what to revoke is not helped by four rows
 * all called DESKTOP-7F2K.
 *
 * Kept in its own plain file, not in credentials.bin and not in the database:
 *
 *   * It is not a secret. Putting it inside the encrypted blob would make it
 *     unreadable exactly when safeStorage is unavailable, which is when we
 *     most want to name the machine in an error message.
 *   * It has to outlive signing out, which clears the credentials.
 *   * It has to outlive the database, which EX-004 may delete and re-sync.
 */

const FILE = 'device.json'

const OS_LABELS: Record<string, string> = {
  Windows_NT: 'Windows',
  Darwin: 'macOS',
  Linux: 'Linux',
}

/** e.g. 'Windows 10.0.26200'. The build number is the part EX-017 cares about. */
function platformLabel(): string {
  const type = osType()
  return `${OS_LABELS[type] ?? type} ${release()}`
}

interface DeviceFile {
  id: string
  name: string
}

function isDeviceFile(value: unknown): value is DeviceFile {
  if (typeof value !== 'object' || value === null) return false
  const file = value as Partial<DeviceFile>
  return typeof file.id === 'string' && file.id.length > 0 && typeof file.name === 'string'
}

/**
 * Reads the device record, creating it on first run.
 *
 * A file that cannot be read or does not hold what it should is replaced
 * rather than treated as fatal. The cost is one stale row in the portal's
 * device list; the alternative is an examiner who cannot sign in because of a
 * JSON file, half an hour before a session.
 */
export function loadDevice(userDataDir: string): Device {
  const path = join(userDataDir, FILE)
  const platform = platformLabel()

  if (existsSync(path)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
      if (isDeviceFile(parsed)) {
        // The name is re-read from the OS every launch: a computer that has
        // been renamed should show its new name, and the id is what ties the
        // row together anyway.
        const name = hostname() || parsed.name
        if (name !== parsed.name) write(path, { id: parsed.id, name })
        return { id: parsed.id, name, platform }
      }
      console.warn(`[device] ${FILE} is not a device record; writing a new one`)
    } catch (err) {
      console.warn(`[device] ${FILE} could not be read, writing a new one: ${String(err)}`)
    }
  }

  const fresh: DeviceFile = { id: randomUUID(), name: hostname() || 'Unnamed computer' }
  write(path, fresh)
  return { ...fresh, platform }
}

function write(path: string, device: DeviceFile): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(device, null, 2)}\n`, 'utf8')
}
