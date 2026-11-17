# Running ExtraSchool on your machine

For somebody setting this up for the first time. The [README](../README.md)
has the architecture and the task plan; this is the part that gets you from a
clean machine to a working stack, plus the things that have actually gone
wrong rather than the things that might.

Nothing here needs a secret from anybody else. Do not ask for a copy of
someone's `.env` — you build your own, and theirs contains credentials you
have no reason to hold.

## What you need first

| | |
| --- | --- |
| Docker | Postgres runs in it. Nothing else does. |
| Node 22+ and pnpm 10+ | `corepack enable` is the easiest way to the right pnpm |
| [uv](https://docs.astral.sh/uv/) | fetches Python 3.12 itself; you do not need Python installed |
| gcloud CLI | only for the tasks that touch Cloud Storage, Vertex or TTS — nothing calls them yet |

## The short version

```bash
make setup          # .env, dependencies, git hooks, containers, verification
uv run alembic upgrade head
make seed
make dev-check
```

Then in separate terminals:

```bash
make api                                   # http://127.0.0.1:8000
pnpm --filter @extraschool/web dev         # http://127.0.0.1:5173
```

Sign in with `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` from your `.env`.

## Three things that will stop you

**Change `SECRET_KEY` in `.env` before anything else.** Settings validates at
construction and explicitly refuses the `change-me…` placeholder from
`.env.example`, so the API will not start. Generate one:

```bash
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

**Run the migrations.** `make setup` does not. Without them the API starts
happily and then returns 500 from anything that reads a table — the error
says "relation does not exist" and nothing points at the cause.

```bash
uv run alembic upgrade head     # currently 0008_examiner_code_requests
```

**`make seed` is not optional.** Since `SH-014` every endpoint asks for a
permission, and an administrator with no role grant can sign in and then be
refused by everything — which looks exactly like broken authorisation rather
than a missing row. `make seed` creates the account *and* grants it, and
backfills an account seeded before that landed. Running it twice is safe.

## You do not need anyone's credentials

**Email.** `SMTP_BACKEND=sink` writes `.eml` files into `mail-sink/` instead
of sending. That is where password-reset links and examiner sign-in codes
appear. Open the newest file in the folder; the six-digit code is in the
body. No SMTP account required.

**Google Cloud.** Still nothing for day one. No endpoint signs a storage URL
yet — PT-012 adds the first — so the API starts, the tests pass and the
portal works with no Google login at all. Credentials are discovered the
first time something asks for a signed URL, deliberately, so that a machine
without them fails at that one call rather than refusing to start.

When you do need it (SH-017 built the service; PT-012 is the first caller):

```bash
gcloud auth application-default login
make storage-check          # round-trips a file through the real bucket
```

`storage-check` will tell you if you are missing the second half. A human
account cannot sign a URL — the signature has to name a service account — so
someone has to add you to `dev_signers` in `infra/terraform/platform`, which
grants `roles/iam.serviceAccountTokenCreator` on `es-dev-signer`. Then put
that account in `GCS_SIGNER_SERVICE_ACCOUNT`.

The bucket is real on purpose. Signed URLs, IAM and CORS are the parts an
emulator gets wrong, and finding that out the week before a release is how
this goes badly.

## Things that have actually gone wrong

**Port 8000 may already belong to something else.** It is the one port this
project does not make unusual, and on at least one machine another
application owns it — `make api` reports success while requests reach the
other service. If `curl http://127.0.0.1:8000/health` answers with something
that is not this API, move:

```bash
uv run uvicorn extraschool_api.main:create_app --factory --reload --port 18000
VITE_API_TARGET=http://127.0.0.1:18000 pnpm --filter @extraschool/web dev
```

Postgres is on **15432**, bound to localhost, deliberately — see the README
for why.

**On Windows the API needs `--reload`.** `make api` includes it. psycopg
cannot run async on Windows' default event loop, and without it every
database call fails; the app detects this and refuses to start with an
explanation rather than serving broken requests.

**`uvicorn --reload` does not always notice a change.** Twice in one day it
kept serving old code after an edit. If a change you just made is not taking
effect, restart it before debugging anything else.

**If eslint or tsc cannot resolve `vitest`, run `pnpm install`.** The
workspace links broke once and the symptom was a hundred type errors in
files nobody had touched.

**Run `pnpm --filter @extraschool/examiner build` before the e2e suite.**
Playwright runs against `out/` and deliberately does not rebuild — a suite
that silently rebuilds can pass against code you are not looking at. The cost
is that stale output produces a failure that looks like a real bug.

## The desktop app

```bash
pnpm --filter @extraschool/examiner portal:fake   # the stand-in portal
pnpm --filter @extraschool/examiner dev
```

The stub prints the sign-in code in its own terminal. Any address works.

**Against the real API instead**, now that `PT-041` has landed:

```bash
EXAMINER_PORTAL_URL=http://127.0.0.1:8000/api pnpm --filter @extraschool/examiner dev
```

Note the `/api`. Type any address into the sign-in screen and it becomes an
examiner account on the spot (ADR 0009) — no organiser, no seeding. Codes
arrive in `mail-sink/`, not in a real inbox.

**Wait a minute between a brand-new account and its first code.** The mailer
holds one message per address per minute (`EMAIL_RATE_PER_ADDRESS_SECONDS`),
and the endpoint answers `202` whether or not the mail went out. Inside that
minute the code is silently dropped and `mail-sink/` stays empty, which looks
exactly like a broken sign-in.

`apps/examiner/README.md` has the command for running the client's contract
suite against a live API, which is the fastest way to confirm your stack is
wired together correctly.

**Building an installer needs no Visual Studio.** `electron-builder.yml` sets
`npmRebuild: false`, because the only native dependency ships N-API builds
that work in Electron untouched.

```bash
pnpm --filter @extraschool/examiner package   # release/*.exe
```

## Before you report a bug

Some things are known gaps rather than faults:

- **The word list is empty.** Download the template from the Spell Bee screen
  and upload it back to get some rows.
- **Every word is read by your computer's own voice.** Recorded audio arrives
  with `PT-039`; until then it falls back to speech synthesis, so the accent
  differs by machine.
- **The examiner app's installer has no icon**, and SmartScreen warns on
  first run. Both are deliberate — see `apps/examiner/build/README.md` and
  the README's settled decisions.
- **"Send logs" saves a file and sends nothing.** No endpoint owns it yet.

`apps/examiner/docs/MANUAL-TEST.md` lists the rest, so a tester does not
spend a morning reporting them.

## Checking you are done

```bash
make check     # everything CI runs: ruff, pytest, eslint, prettier, tsc, vitest
```

Expect 463 Python tests and 507 JavaScript ones, all passing.
If the Python suite takes more than a few minutes, something is wrong with
the database connection rather than with the tests.
