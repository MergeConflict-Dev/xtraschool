import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)))

/** The built main bundle. `pnpm build` writes it; the tests do not. */
export const MAIN = join(PACKAGE_DIR, 'out', 'main', 'index.js')

/**
 * Every run gets its own user-data directory.
 *
 * Not a convenience. The app keeps its database, its logs and its stored
 * refresh token under `userData`, so tests sharing one would carry a signed-in
 * session and a word list between them — and a developer who is also an
 * examiner would have the suite write into their real session data.
 */
export function launchArgs(userData: string): string[] {
  return [MAIN, `--user-data-dir=${userData}`]
}

/**
 * The environment the app has to start in.
 *
 * `ELECTRON_RUN_AS_NODE` is deleted for the same reason `scripts/dev.mjs`
 * deletes it: VSCode's extension host exports it, every terminal spawned from
 * VSCode inherits it, and with it set electron.exe starts as plain Node and
 * the main process dies on `app.enableSandbox` with a message that does not
 * mention the cause. Playwright inherits this process's environment, so the
 * variable has to be removed here too — a test suite that only fails inside
 * the editor is worse than one that fails everywhere.
 */
export function launchEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  delete env['ELECTRON_RUN_AS_NODE']
  return { ...env, ...extra }
}

/**
 * The electron executable, for the one test that has to spawn a copy
 * Playwright is not driving.
 *
 * `electron`'s main export is the path to the binary when it is loaded from
 * Node rather than from inside Electron — that is the package's documented
 * behaviour. `createRequire` because this file is ESM and the package has no
 * ESM entry point for it.
 */
export function electronBinary(): string {
  return createRequire(import.meta.url)('electron') as string
}
