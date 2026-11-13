// Launcher for `electron-vite dev`, because of one environment variable.
//
// VSCode's extension host exports ELECTRON_RUN_AS_NODE=1, and every terminal
// spawned from VSCode inherits it. electron-vite spawns electron.exe, which
// reads that variable and starts as plain Node instead of Electron: the main
// process then dies on `app.enableSandbox` with "Cannot read properties of
// undefined", and nothing in the message mentions the cause.
//
// electron.exe reads it before any of our code runs, so main/index.ts cannot
// clear it for itself. It has to be gone from the environment of whoever
// spawns the process — which is this file.
//
// Found the hard way in the EX-019 spike; see
// spikes/ex-019-content-protection/run.js.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)))

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

// pnpm puts node_modules/.bin on PATH for its own scripts, but this file is
// also worth running as `node scripts/dev.mjs` — which is how it gets used
// when something has already gone wrong and pnpm is the suspect.
env.PATH = [join(packageDir, 'node_modules', '.bin'), env.PATH].filter(Boolean).join(delimiter)

const args = process.argv.slice(2)
if (args.length === 0) args.push('dev')

/**
 * Piper, before anything that needs it.
 *
 * The binary and the voice are 98 MB and gitignored, so a fresh clone has
 * neither -- and with the system-voice fallback gone, an examiner app
 * without them is silent. It looks broken rather than unconfigured, and the
 * only clue is a console warning nobody is reading during a session.
 *
 * Worse, `electron-builder` packages whatever is in `resources/` at the
 * time. Run on a clean CI checkout, that produced an installer with no
 * voice in it: every examiner who installed it would get silence.
 *
 * So this is not a setup step somebody can forget. It is idempotent and
 * costs one `existsSync` once the files are there, which is the normal
 * case, so it is cheap enough to run before every dev and every build.
 */
function ensurePiper() {
  if (existsSync(join(packageDir, 'resources', 'piper', 'piper', 'piper.exe'))) return

  // console.warn rather than log: this is the one thing standing between a
  // fresh clone and a silent app, and the repo's lint only allows warn/error.
  console.warn('Piper is not here yet; fetching it (98 MB, once).')
  const result = spawnSync('node', [join(packageDir, 'scripts', 'fetch-piper.mjs')], {
    stdio: 'inherit',
    env,
  })

  // Not fatal. Somebody offline, or behind a proxy that blocks GitHub,
  // should still be able to work on everything that is not the audio --
  // which is most of the app. The warning says what they will see.
  if (result.status !== 0) {
    console.warn('')
    console.warn('Could not fetch Piper. The app will run, but no word will be spoken.')
    console.warn('Run `pnpm --filter @extraschool/examiner fetch:piper` when connected.')
    console.warn('')
  }
}

// `preview` runs an already-built app, which has its own copy under
// resources/. Fetching for it would be downloading into the wrong place.
if (args[0] === 'dev' || args[0] === 'build') ensurePiper()

// shell: true so the node_modules/.bin shim resolves on Windows, where it is
// a .CMD rather than an executable.
const child = spawn('electron-vite', args, { stdio: 'inherit', env, shell: true })

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
