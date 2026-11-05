import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { app, safeStorage } from 'electron'

/**
 * The examiner's session token, at rest.
 *
 * safeStorage encrypts with a key held by the operating system — DPAPI on
 * Windows, tied to the logged-in user account. Another user on the same
 * machine, or the same file copied to another machine, cannot decrypt it.
 *
 * What it does not defend against: code running as that same user. It raises
 * the cost of casual exposure — a file copied off a shared laptop, a backup, a
 * support bundle — and nothing more. Our threat model (DEVELOPMENT.md 6) is an
 * honest examiner, not an attacker with their login.
 */

const FILE = 'credentials.bin'

function credentialsPath(): string {
  return join(app.getPath('userData'), FILE)
}

/**
 * False means the OS will not give us a key. On Windows this should not
 * happen; on a misconfigured Linux desktop with no keyring it does.
 *
 * There is deliberately no plaintext fallback. A token written in the clear
 * because encryption was unavailable is a token nobody knows is in the clear,
 * and the failure would be invisible for exactly as long as it mattered.
 * EX-003 shows the examiner a real error instead.
 */
export function isSecretStorageAvailable(): boolean {
  return safeStorage.isEncryptionAvailable()
}

export function storeToken(token: string): void {
  if (!isSecretStorageAvailable()) {
    throw new Error('Secure storage is unavailable; refusing to write a token in plain text')
  }

  const path = credentialsPath()
  mkdirSync(dirname(path), { recursive: true })
  // mode is close to meaningless on Windows, where the user data folder is
  // already per-user. Set anyway: this file must never widen if the app is
  // ever run anywhere else.
  writeFileSync(path, safeStorage.encryptString(token), { mode: 0o600 })
}

/**
 * Returns null when there is no token, and also when there is one we cannot
 * read — a file written by a different Windows account, or restored from
 * another machine's backup. Both mean the same thing to the caller: sign in
 * again. The unreadable file is removed so it cannot fail forever.
 */
export function readToken(): string | null {
  const path = credentialsPath()
  if (!existsSync(path)) return null

  if (!isSecretStorageAvailable()) {
    console.warn('[secrets] secure storage unavailable; cannot read the stored token')
    return null
  }

  try {
    const token = safeStorage.decryptString(readFileSync(path))
    // An empty string is not a token. Treat it as absent rather than handing
    // back something that will fail an Authorization header later.
    return token.length > 0 ? token : null
  } catch (err) {
    console.warn(`[secrets] stored token could not be decrypted, discarding: ${String(err)}`)
    clearToken()
    return null
  }
}

export function clearToken(): void {
  rmSync(credentialsPath(), { force: true })
}

/** Whether a token is on disk, without decrypting it. For diagnostics. */
export function hasStoredToken(): boolean {
  return existsSync(credentialsPath())
}
