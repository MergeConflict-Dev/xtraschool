// Launcher, because of one environment variable.
//
// VSCode's extension host exports ELECTRON_RUN_AS_NODE=1, and every terminal
// spawned from VSCode inherits it. With it set, electron.exe starts as plain
// Node: `require('electron')` returns the path to the binary instead of the
// API object, and main.js dies on `app.whenReady` with "Cannot read properties
// of undefined". The cause is nowhere in the message.
//
// electron.exe reads the variable before main.js runs, so main.js cannot
// unset it for itself. It has to be cleared by whoever spawns the process.
//
// Run under plain Node, `require('electron')` is the path to the binary —
// which is exactly what we need here.

const { spawn } = require('node:child_process')
const electron = require('electron')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

spawn(electron, ['.'], { stdio: 'inherit', env, cwd: __dirname }).on('exit', (code) => {
  process.exit(code ?? 0)
})
