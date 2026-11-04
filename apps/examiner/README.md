# @extraschool/examiner

The Spell Bee examiner desktop app. **Windows only** — see below, it is not a
cost decision. `EX-001` builds the shell; the exam itself arrives in `EX-008`
through `EX-010`.

## Running it

```bash
pnpm --filter @extraschool/examiner dev
```

| | |
| --- | --- |
| `dev` | electron-vite dev server, HMR in the renderer |
| `build` | bundles main, preload and renderer into `out/` |
| `preview` | runs the built bundle, as the shipped app loads it |
| `typecheck` | `tsc --build` |
| `package` | NSIS installer into `release/` — `EX-013` owns this properly |

Every script goes through `scripts/dev.mjs`, which exists for one reason: it
deletes `ELECTRON_RUN_AS_NODE` from the environment. VSCode's extension host
exports it, every terminal spawned from VSCode inherits it, and with it set
`electron.exe` starts as plain Node — the app then dies on `app.enableSandbox`
with "Cannot read properties of undefined", and nothing in the message points
at the cause. `electron.exe` reads it before any of our code runs, so the app
cannot clear it for itself.

## Shape

```
src/main/       Node. Windows, security, IPC handlers, updates.
src/preload/    The only bridge. Sandboxed, CommonJS.
src/renderer/   React 19 + packages/ui. No Node, no filesystem.
src/shared/     Types and strings both sides need. Imports nothing.
```

`src/shared` may never import `electron`: the renderer compiles it too, and it
has no access to that module.

One `tsconfig.json` covers all four rather than splitting into node and web
projects. Splitting means `src/shared` belongs to two composite projects,
which is a fight with `tsc` that buys little here — eslint already enforces
the boundary, giving `main` and `preload` Node globals and the renderer
browser globals, which is where the mistakes actually are.

## Decisions worth knowing before you change something

**The examiner overlay has to be its own BrowserWindow.** Not a styled div, not
a child window. `setContentProtection` ends in `SetWindowDisplayAffinity`,
which takes an `HWND`, and a div does not have one. `EX-010` adds it; the
two-window shape is imposed by the OS and is not open to simplification.

**Windows 10 version 2004, build 19041, is a hard floor.** Below it the
affinity flag silently degrades to `WDA_MONITOR`: the call still returns
`TRUE`, the word is still not leaked, but the overlay captures as a black
rectangle sitting over the students' view and the examiner cannot tell.
`platform.ts` detects it and logs; `EX-017` turns that into a refusal to start
a session, because a warning during a live round is a warning nobody reads.

**Windows only is the product, not the budget.** macOS sets
`NSWindow.sharingType = .none`, but any app using `ScreenCaptureKit` captures
the window regardless — Apple no longer offers this guarantee. Linux has no
equivalent at all. Windows is the only platform where the core feature works.

**The preload is CommonJS while main is ESM.** A sandboxed preload cannot be an
ES module, and the sandbox is worth more than format consistency. Hence
`index.cjs` and the `format: 'cjs'` override in `electron.vite.config.ts`.

**`ipcRenderer` is deliberately not exposed.** Handing it over would let any
script reaching the renderer call every channel main has ever registered —
the whole attack surface instead of one function. New capabilities get a named
function in `preload/index.ts` and a handler in `main/ipc.ts`, never a generic
`invoke(channel, ...args)`.

**The CSP is delivered twice, and the two are not identical.** Development gets
a header from `main/security.ts`; production gets a meta tag injected at build
time, because `onHeadersReceived` does not fire for `file://` URLs and the
header protects nothing in the build that ships. `frame-ancestors` lives only
on the header — a `<meta>` element ignores it, and Chromium logs a warning
saying so.

**Renderer warnings and errors are forwarded to the main process log.** A CSP
violation or a failed import otherwise appears only in devtools nobody has
open, and the window just sits there blank. Info and debug are left out: noise,
and this log will carry a child's name once sessions are real.

**Updates install on quit, never while running.** An examiner is in front of a
room of children. `autoDownload` stays on because the download is harmless; it
is the install that waits. There is no periodic check — a session can run for
hours and there is nothing to gain from finding an update halfway through one.

**There is no code-signing certificate**, by decision. SmartScreen warns on
first run and examiners click through. The consequence is in
`electron-builder.yml`: `verifyUpdateCodeSignature: false`, because
electron-updater otherwise checks a signature that does not exist and every
update fails.

## What EX-001 does not do

No auth, no database, no sync, no audio, no exam. The renderer is a single card
proving three things: `packages/ui` renders here exactly as in the portal, the
`contextBridge` round-trip works and is typed end to end, and the Windows build
check reaches the UI so `EX-017` has somewhere to go. `EX-009` replaces all of
it.

Verified by building and running: main, preload and renderer bundle; the app
starts; `getAppInfo` completes across the bridge; no CSP violations in the
production build. **It has not been looked at carefully in a browser** — the
window renders without errors, which is not the same as looking right.
