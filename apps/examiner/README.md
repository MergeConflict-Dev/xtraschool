# @extraschool/examiner

The Spell Bee examiner desktop app. **Windows only** — see below, it is not a
cost decision. Sign-in, sync, the word list, the exam engine, the student
stage and the examiner card are all built; what is left is packaging
(`EX-013`), testing (`EX-015`, `EX-018`) and the pilot (`EX-016`).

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
which takes an `HWND`, and a div does not have one. `EX-010` built it in
`src/main/overlay.ts` with its own renderer entry (`src/renderer/overlay.*`);
the two-window shape is imposed by the OS and is not open to simplification.

**The card has never been seen on a real screen share.** `EX-010`'s window is
unit-tested — protection on before first paint, frameless, unfocusable, above
a full-screen share — but whether Windows actually excludes it from Teams and
from Zoom is `EX-018`, and that needs a person with both of them open.
`EX-019` has answered it for one Chromium capture path and nothing else.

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
`electron-builder.ts`: `verifyUpdateCodeSignature: false`, because
electron-updater otherwise checks a signature that does not exist and every
update fails.

## Storage (EX-002)

```
%APPDATA%\ExtraSchool Spell Bee Examiner\             packaged
%APPDATA%\ExtraSchool Spell Bee Examiner (Staging)\   packaged, -staging tag
%APPDATA%\ExtraSchool Examiner (dev)\                 pnpm dev
  examiner.db          SQLite: words, audio, sessions, session_words, sync_state
  credentials.bin      the session token, encrypted by the OS
```

`app.setName()` fixes those paths deliberately. The default is the package
name, which produced `AppData\Roaming\@extraschool\examiner` — a location
derived by accident from a scoped npm name. The dev suffix is on purpose: a
developer who is also an examiner must not have test runs write into real
session data.

**A staging build is a separate app.** `identityFor` in `src/shared/release.ts`
gives a `-staging` version its own `appId` and product name, so it installs
into its own directory, gets its own entry in Add/Remove Programs, and writes
to the folder above rather than production's. Before that it shared both: the
staging installer replaced the production app, the app that came up read
production's database, and `adoptPortal` emptied the word list because the
portal had changed under it. Both can now be installed at once; the window
title and the pre-flight screen say which is which.

A beta or an alpha deliberately does *not* separate — it is the production app
on its way to `latest` and has to update in place.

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

**Word ids are the portal's UUIDs, not integers (schema v2).** v1 declared
`words.id INTEGER`, on the assumption that the server allocated sequential
ids. `PT-038` showed it does not: every portal table uses a UUID primary key,
and words are not the exception -- a sequential id would leak the size of the
word list and the order words were added. The tables are `STRICT`, so a UUID
arriving in an INTEGER column is refused rather than coerced, and SQLite
cannot `ALTER` a column's type; v2 is therefore the twelve-step rebuild of
`words`, `audio` and `session_words`, carrying existing rows across with
`CAST`. The order matters -- children are dropped before `words`, and
`audio_new` references `words_new` so that `ALTER TABLE ... RENAME` rewrites
the clause rather than cascading rows out of it.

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

## Logs and crashes (EX-014)

```
%APPDATA%\ExtraSchool Examiner (dev)\logs\
  examiner.log      the current run
  examiner.1.log    .. examiner.5.log, oldest dropped
```

**There is no logger API, on purpose.** `console.warn` and `console.error`
are teed in `main/log`: they still print to the terminal exactly as before,
and they also land in a file. Introducing `log.warn()` would have meant
editing two dozen correct call sites and then remembering to use it forever
— and the call somebody forgets is the one in the error path nobody
exercises, which is precisely the line that would have explained the crash.
Anything written from today onwards is captured without its author knowing
this file exists, which is the only way that stays true.

What the terminal is in development, this file is in production. An
examiner's laptop has no terminal attached, and until now a warning from a
school hall at 9am went nowhere at all.

**Rotation is by size, not by day.** A daily log keeps seven files from a
week nobody used the app and loses the start of the one session that went
wrong. Six files of 1 MiB is small enough to attach to an email.

**Writes are synchronous.** The whole point of this file is to still be
there after the process stopped existing, and an append that was queued when
the renderer took main down with it is an append that never happened. The
volume makes that affordable: warnings and errors only, so a good session
writes nothing.

**An uncaught exception does not end the app.** Installing the handler
suppresses Electron's default, which is to die. That is deliberate: the
examiner is in front of a room of children, the session is written through to
SQLite as it happens, and a main process that limps is worth more than one
that vanishes mid-word. It is recorded and reported either way, and they can
restart between students rather than in front of them.

**Everything is scrubbed once, in `log/redact.ts`** — on the way to the file,
into an export, and into a crash report. One function rather than three,
because three would eventually disagree and the one that forgot would be the
one that left the building. Addresses keep their first letter and domain
(`a***@dps.edu.in` — which school, not which teacher), Windows profile names
become `<user>`, and anything naming itself a token is removed. Session and
word ids are deliberately **kept**: a support conversation opens with "which
session?", and a log that scrubbed the only handle on the answer is a log
nobody can act on.

This was written before it was needed. Today nothing in this app logs a
person's name — `sessions` has no student column. `EX-007` adds one, and on
that day the log starts carrying children's names on examiners' laptops.
Redaction added afterwards protects the logs written after it; the ones
already on disk, and already emailed to support, are the ones that mattered.

**"Save logs…" writes a file; it does not upload one.** No endpoint exists to
upload to and nothing in the portal plan owns one. A silent upload would be
worse than none: the examiner presses a button, sees a tick, and has no idea
what left the building. The bundle opens with the version, the Windows build,
the schema version and how many sessions are waiting to upload — the
questions support would otherwise ask by email, of somebody standing in a
corridor between students.

**Crash reporting is off unless `EXAMINER_SENTRY_DSN` is set.** Opt-in, with
no DSN in the source. The users are examiners in Indian schools, the subjects
are children, and every other byte of this product is in `asia-south1` on
purpose; opening a pipe that ships stack traces to a third-party processor
abroad is a decision for whoever owns that data, not a default a developer
slipped in. `EX-013` decides whether the shipped installer carries one.

Worth knowing if you ever upgrade the SDK: **Sentry 11 replaced
`sendDefaultPii: false` with `dataCollection`, and inverted the defaults.**
`userInfo`, `stackFrameVariables`, `databaseQueryData`, headers, cookies and
query params are all **true** unless you say otherwise — meaning the SDK
would, by default, transmit the local variables held in every stack frame at
the moment of a crash. In this app that is where the word, and after
`EX-007` a child's name, is sitting. `log/sentry.ts` turns every category off
by name rather than trimming it to the dangerous ones, so that an upgrade
adding a new category cannot quietly enable it.

**The renderer reports through one named IPC function.** Sentry's renderer
SDK would inject its own preload into our sandboxed renderer to collect
errors there; one more named channel is a smaller thing to own than a second
bridge nobody wrote. `getSessions: () => []` is what stops it attaching.

## Releasing (EX-013)

An installer is cut from a tag, never from a merge:

```bash
git tag -a examiner-v1.4.0 -m "What changed, in words an organiser could read."
git push origin examiner-v1.4.0
```

`.github/workflows/release.yml` then builds on a `windows-latest` runner and
publishes a **draft** GitHub release with the NSIS installer attached. The
draft is the approval step: nothing updates until a person publishes it,
because publishing makes that build the update feed for every installed copy.

The tag is the only source of the version — the workflow stamps
`package.json` from it. `apps/examiner/package.json` stays at `0.0.0` in the
repository on purpose; a version kept in step by hand is a step somebody
forgets, and the failure is a release that calls itself 0.0.0 and never
updates anything.

**The tag prefix is not decoration.** `v1.2.3` will belong to the API and the
portal once `SH-023` lands, and a shared tag would deploy a backend because
somebody shipped a desktop fix.

### Channels

Derived from the version, not configured per environment:

| Tag | Channel | GitHub |
| --- | --- | --- |
| `examiner-v1.4.0` | `latest` | release |
| `examiner-v1.4.0-beta.2` | `beta` | prerelease |
| `examiner-v2.0.0-alpha.1` | `alpha` | prerelease |

A build flag could be set wrong once, and then every later update of that
install is wrong too — a beta would quietly follow the stable feed and update
itself out of the beta, which looks like the update system working. The
version ships inside the installer, so it cannot disagree with itself.
Anything unrecognised (`-rc.1`, `-pilot`) is treated as a beta: the safe
direction, since the alternative pushes a test build to every examiner.

### What examiners will see

**SmartScreen warns on first run.** "Windows protected your PC" — *More info*
→ *Run anyway*. The installer is unsigned by decision: a certificate costs
more per year than this project's entire cloud bill, and Microsoft documents
that it would not remove the prompt at this download volume. `SH-022`'s
training covers the dialog, and the release notes say it too.

**Windows 10 version 2004 (build 19041) is a hard floor.** Below it the app
refuses to start a session, because the examiner's card would render as a
black rectangle on the shared screen rather than disappearing.

### Building one locally

```bash
pnpm --filter @extraschool/examiner package   # release/, --publish never
```

This works on a machine with only Node — no Visual Studio, no C++ workload.
`electron-builder.ts` sets `npmRebuild: false`, because `better-sqlite3` is
the only native dependency and it ships N-API prebuilds, which are ABI-stable
across Node and Electron. With the default, electron-builder shells out to
node-gyp and fails with *"Could not find any Visual Studio installation to
use"*.

That is safe only while every native dependency is N-API. **If you add one
that is not, the packaged app will die on `require()` at launch on the
examiner's machine** — the e2e launch test is what catches that, which is why
it exists.

### Not proven yet

An installer **has** been built locally — `ExtraSchool-Examiner-<version>-setup.exe`,
about 140 MB, with its `latest.yml` update manifest beside it. What has not
happened is a release: no tag has been pushed, so the workflow itself has
never run.

The update path has never run end to end either. That needs a published
release and a machine with an older build on it, and it belongs with
`EX-018`'s verification pass. Until then, `electron-updater` is wired and
untested against a real feed.

The installer also has **no icon** — see `build/README.md`. It carries
Electron's default one, which is the wrong thing to hand an examiner.

## Checking the portal and this client agree (PT-041)

`src/main/api/contract.ts` is the specification both sides were built
against. `scripts/fake-portal.mjs` is one implementation of it and the real
API is the other, and `src/main/api/contract.test.ts` can be pointed at
either — which is the only way to find out whether they actually agree.

Against the stub, which is what `pnpm test` does:

```bash
pnpm --filter @extraschool/examiner exec vitest run src/main/api/contract.test.ts
```

Against the real API. It needs a short access-token lifetime so the suite
can watch one expire, the mailer's own per-address throttle off so this
client's throttle is the one being measured, and a mail sink to read codes
out of — the real portal emails them rather than printing them:

```bash
# terminal 1
EXAMINER_ACCESS_TTL_SECONDS=2 EMAIL_RATE_PER_ADDRESS_SECONDS=0 MAIL_SINK_DIR=/tmp/examiner-sink   uv run uvicorn extraschool_api.main:create_app --factory --reload --port 18010

# terminal 2 — the suite signs in as six examiners and one disabled account,
# those accounts no longer have to exist first: ADR 0009 creates an
# examiner for any unclaimed address on its first code request.
CONTRACT_PORTAL_URL=http://127.0.0.1:18010/api CONTRACT_MAIL_SINK=/tmp/examiner-sink   pnpm --filter @extraschool/examiner exec vitest run src/main/api/contract.test.ts
```

Run on 2026-11-12 against PT-041: **7 of 7 pass.** It found three real
divergences on the way there, all of which were bugs in the API rather than
in this client:

- `/auth/examiner/me` returned the examiner but not the device, and this
  client reads `me.device.name` — a crash on an examiner's laptop, not a
  failing assertion here.
- A second code request inside the minute answered 202 instead of 429, so
  the resend countdown had nothing to count. Fixed by throttling on the
  address *before* looking it up, which is what lets a 429 be returned
  without it revealing whether the address has an account.
- A disabled examiner got no code at all, so they would have sat waiting
  for an email that was never coming. `contract.ts` puts `account_disabled`
  at verify, and it is right to: getting that far proves they hold the
  mailbox, so telling them then reveals nothing to anybody else.

## What is not built yet

No sync (`EX-004`), no cached audio (`EX-011`), no word list (`EX-006`), no
session setup screen (`EX-007`), no examiner card (`EX-010`), no upload
(`EX-012`). `words` and `audio` are still filled by hand; `sessions` and
`session_words` are written for real.

Verified by running, not only by building: main, preload and renderer bundle;
the app starts; `better-sqlite3` loads in the real main process; the database
migrates to v1 on a cold start with WAL and `STRICT` tables on disk;
`device.json` is written on first launch; `logs/examiner.log` is written with
a header, the Sentry status line and a closing `quit`; no CSP violations and
no deprecation warnings. 140 tests cover the migration runner, every
constraint the schema relies on, the refresh and sign-out rules, the six
boxes, the exam engine against both a faked recorder and a real SQLite file,
the stage's countdown and keys, log rotation, and the auth client against the
stub portal over real HTTP.

Sign-in, the session and the stage **have** now been clicked through by a
person, including the sign-out-everywhere warning with the portal down and a
reload mid-session. `safeStorage` is still not unit-tested — it needs a real
Electron process, so it is exercised by running the app rather than by
vitest.

Not yet exercised by a person: the **Save logs…** dialog, **Open logs
folder**, and the crash paths (`uncaughtException`, `render-process-gone`).
The file writer and the scrubber are tested; the handlers that call them are
four lines each and have only been read.
