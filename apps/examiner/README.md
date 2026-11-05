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

## Storage (EX-002)

```
%APPDATA%\ExtraSchool Spell Bee Examiner\     packaged
%APPDATA%\ExtraSchool Examiner (dev)\         pnpm dev
  examiner.db          SQLite: words, audio, sessions, session_words, sync_state
  credentials.bin      the session token, encrypted by the OS
```

`app.setName()` fixes those paths deliberately. The default is the package
name, which produced `AppData\Roaming\@extraschool\examiner` — a location
derived by accident from a scoped npm name. The dev suffix is on purpose: a
developer who is also an examiner must not have test runs write into real
session data.

**`better-sqlite3` needs no rebuild for Electron.** Version 13 ships N-API
prebuilds, and N-API is ABI-stable across Node and Electron versions, so the
same binary loads in both. That means no `@electron/rebuild`, no ABI
mismatches at package time, and — the part that matters daily — the unit tests
run under plain Node against the exact binary the app uses. Verified in
Electron 45 before committing to it.

If that ever stops being true, `node:sqlite` is in Electron 45's Node 24 and
was tested working. It would remove the dependency entirely at the cost of an
experimental API.

**Tables are `STRICT`.** Without it SQLite stores a string in an integer
column and hands it back on read. On a column like `plays` that is a wrong
number in a child's session record, discovered at upload, long after the
session.

**Foreign keys are enabled per connection.** SQLite defaults them off for
backwards compatibility, and without `PRAGMA foreign_keys = ON` every
`REFERENCES` clause in the schema is a comment.

**Migrations use `PRAGMA user_version`**, not a migrations table: one integer
in the file header that cannot disagree with itself, and readable before the
schema exists. Each runs in a transaction that also advances the version, so a
failure leaves the previous version rather than a state no code expects. DDL
is transactional in SQLite, which is what makes that work.

**Never edit a migration that has shipped.** An examiner's machine has already
run it; changing the text changes only what new installs get, and the two
silently diverge. Add another one.

**A database from a newer build is refused, not migrated.** Downgrading is the
one case migrations cannot handle, and running old code against a newer schema
could corrupt a session that cannot be re-run.

**`session_words` denormalises the word text and level.** A word can be edited
or withdrawn between a session and its upload, and the record of what was
actually asked must not change underneath it. Withdrawn words are soft-deleted
for the same reason: out of the drawing pool, still present for sessions that
asked them.

**`safeStorage` has no plaintext fallback.** If the OS will not give us a key,
`storeToken` throws. A token written in the clear because encryption was
unavailable is a token nobody knows is in the clear, and the failure would be
invisible for exactly as long as it mattered. An unreadable `credentials.bin`
— written by a different Windows account, or restored from another machine's
backup — is treated as "not signed in" and deleted, so it cannot fail forever.

safeStorage raises the cost of casual exposure: a file copied off a shared
laptop, a backup, a support bundle. It does not defend against code running as
that same user, and is not claimed to.

## What is not built yet

No auth (`EX-003`), no sync (`EX-004`), no audio, no exam engine (`EX-008`).
The schema has the tables those will fill; nothing writes to them yet. The
renderer is two diagnostic cards, which `EX-009` replaces with the student
stage.

Verified by running, not only by building: main, preload and renderer bundle;
the app starts; `getAppInfo` and `getStorageStatus` complete across the bridge;
`better-sqlite3` loads in the real main process; the database migrates to v1 on
a cold start with WAL and `STRICT` tables on disk; no CSP violations. 14 tests
cover the migration runner and every constraint the schema relies on.

**The window has not been looked at carefully** — rendering without errors is
not the same as looking right. `safeStorage` is not unit-tested either: it
needs a real Electron process, so it is exercised by running the app rather
than by vitest.
