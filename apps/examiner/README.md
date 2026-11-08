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
| `portal:fake` | the stand-in portal the sign-in talks to until `PT-041` lands |
| `seed:words` | puts a word list on this computer until `EX-004` can sync one |

Signing in needs something to sign in to, so run both:

```bash
pnpm --filter @extraschool/examiner portal:fake   # prints the code it would have emailed
pnpm --filter @extraschool/examiner dev
```

Any email address works in the stub and the six-digit code is printed in its
terminal, where the email would have gone. `EXAMINER_PORTAL_URL` points the app
somewhere else; in development it defaults to the stub's address.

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

## Signing in (EX-003)

**The portal half does not exist yet.** `PT-041` builds it and is Backlog, so
this was written against a contract rather than a server:
`src/main/api/contract.ts` is that contract, and `scripts/fake-portal.mjs` is
the same contract in executable form — rotation, reuse detection, three
attempts and one code a minute included. `src/main/api/contract.test.ts` runs
the real client against it over real HTTP, which is what keeps the two honest.
When `PT-041` lands, pointing that test at the real API is how the two
implementations get compared.

**No token crosses the contextBridge.** The main process holds both tokens,
makes every authenticated request itself and hands the renderer the answer.
A token in the renderer's heap is a token that any dependency in the React
tree can read, and the renderer is the half of this app most likely to grow
dependencies. `AuthService.authed()` is how `EX-004` will reach the portal.

**Only the portal's own answer signs anyone out.** Not a timeout, not a
refused connection, not a 500. This app is built so a session can run start to
finish with the network down; an examiner who loses wifi in a school hall and
finds themselves signed out has lost the session they came to run. `ApiError`
and `NetworkError` are separate types so that distinction survives all the way
up to the caller.

**One refresh at a time.** Refresh tokens rotate, so the old one dies on first
use. Three requests expiring together would fire three refreshes, two of them
presenting a dead token — which the portal is right to read as a leak, and
which revokes the whole family. The examiner would be signed out mid-session
by their own app working correctly three times at once. `AuthService` keeps a
single in-flight refresh and hands every caller the same promise.

**`net.fetch`, not the global `fetch`.** Chromium's network stack honours the
Windows proxy configuration and the Windows certificate store. Examiners sit
on school and district networks behind proxies that terminate TLS with a root
certificate the administrator installed — present to Chromium, absent from
Node's bundled CA list, where `fetch` fails with a certificate error nobody in
the building can act on.

**Requesting a code always answers 202**, for an address with no account as
much as for one with. Any difference — status, wording, even measurably
different latency — turns the endpoint into a way to ask whether a given
person has an account here, and they are children's teachers. The portal's
password reset does the same and says so at length. The cost lands on this
screen: a mistyped address gets a code that never arrives rather than "no such
account", so the wording is "if that address has an examiner account".

**The device id lives in its own file**, `device.json`, not in the encrypted
blob and not in the database. It is not a secret, it has to outlive signing
out, and it has to outlive a database that `EX-004` may delete and re-sync.
Generating it here rather than letting the portal allocate one is what makes
signing in twice update one row in the organiser's device list instead of
adding a second.

**`safeStorage` availability is asked once at startup**, by
`primeSecretStorage()`. Electron 45 deprecates the synchronous
`isEncryptionAvailable` and will remove it, and the async replacement cannot
be called from the synchronous paths that need the answer. It is cached rather
than re-asked because it cannot change while the app runs: on Windows it is
DPAPI, fixed by the logged-in account.

## Running a session (EX-008, EX-009)

```bash
pnpm --filter @extraschool/examiner seed:words   # 43 words from the prototype
pnpm --filter @extraschool/examiner dev
```

**The engine is in main, beside the database, and writes through as it goes**
rather than saving at the end. A session that ends because the laptop died is
exactly the session nobody can re-run, and the child has gone home. The
renderer is the stage, not the record: a reload mid-session picks up where it
was, because the session was never the renderer's to hold.

**A word the student never heard was not asked.** It is drawn, it sits on the
stage through the countdown, and if the examiner moves on before it plays it
leaves no trace -- not in the asked list, not in the summary, not in
`session_words`. The three exits differ only in whether the word can come
back: `Next` leaves it out of the pool, because the examiner moved past it on
purpose; switching level returns it, because nothing was wrong with the word
and it simply never had its turn.

The prototype instead keeps a skipped word and marks it "skip". That made
sense while the examiner also marked right and wrong; with marking gone --
DESIGN.md 4.5 and 4.6 have no such control -- "asked" has to mean the student
heard it, or the summary is not a count of the words the child was given.

**The pool is read once when the session starts.** It cannot change while one
runs, which is what `EX-005` pauses sync for, and a draw that waits on the
disk is a draw that can stall in front of a room of children.

**The word is never drawn on the stage.** At Level 1 the student hears it and
sees nothing; at Level 2 the meaning appears once it has played. The renderer
*is* given the word -- it has to be, it is what speaks it -- and not showing
it is the stage's job. Keeping it off a shared screen is `EX-010`'s.

**Audio is speech synthesis, which is `EX-011`'s fallback arriving early.**
`EX-011` plays an MP3 generated once by Cloud TTS so that every student hears
the same voice; it needs `EX-004`, which needs `PT-042`. Until then the stage
speaks through the browser, and the accent is whatever the laptop has:
**Windows ships US voices only** -- Electron offers three on the machine this
was written on and all three are `en-US`. Setting `lang` does not help, the
chosen voice is what speaks. The stage says so in its footer rather than
letting an examiner assume the student is hearing the `en-GB` DESIGN.md asks
for.

**There is no examiner card yet**, so at Level 1 the examiner is working by
ear. That is `EX-010`, which needs the `EX-019` spike finished. `H` belongs
with it: there is nothing to hide until there is a window to hide.

Two pieces of scaffolding go away when their real screens arrive: the "Run a
session" card (`EX-007` owns setup) and the summary (`EX-012` owns it,
including Copy results, Next student, and the upload).

## What is not built yet

No sync (`EX-004`), no cached audio (`EX-011`), no word list (`EX-006`), no
session setup screen (`EX-007`), no examiner card (`EX-010`), no upload
(`EX-012`). `words` and `audio` are still filled by hand; `sessions` and
`session_words` are written for real.

Verified by running, not only by building: main, preload and renderer bundle;
the app starts; `better-sqlite3` loads in the real main process; the database
migrates to v1 on a cold start with WAL and `STRICT` tables on disk;
`device.json` is written on first launch; no CSP violations and no deprecation
warnings in the log. 112 tests cover the migration runner, every constraint the
schema relies on, the refresh and sign-out rules, the six boxes, the exam
engine against both a faked recorder and a real SQLite file, the stage's
countdown and keys, and the auth client against the stub portal over real
HTTP.

**No screen here has been clicked through by a person.** The boxes, the
countdown and the keys are tested, the engine is tested, and the window
renders without errors -- but rendering without errors is not the same as
looking right, and nobody has yet heard a word come out of the stage. `safeStorage` is not
unit-tested either: it needs a real Electron process, so it is exercised by
running the app rather than by vitest.
