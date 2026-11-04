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

import { spawn } from 'node:child_process'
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

// shell: true so the node_modules/.bin shim resolves on Windows, where it is
// a .CMD rather than an executable.
const child = spawn('electron-vite', args, { stdio: 'inherit', env, shell: true })

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
