# ExtraSchool Talent Platform

Monorepo root. Portal (web) and Spell Bee Examiner (desktop) over one FastAPI backend on Google Cloud.

## Getting started

Needs Docker, Node 22+, pnpm 10+, and [uv](https://docs.astral.sh/uv/). uv fetches Python 3.12 itself.

```bash
make setup          # .env, dependencies, git hooks, containers, verification
make dev-check      # is the local stack actually usable?
make check          # everything CI runs
```

`make help` lists every target. The common ones:

| Target | What it does |
| --- | --- |
| `make up` / `down` | Start / stop Postgres |
| `make reset` | Destroy the containers **and their data**, then start fresh |
| `make db-shell` | psql against the local stack |
| `make seed` | Demo data (no rows until the first real tables land) |
| `uv run alembic upgrade head` | Apply migrations |
| `make dev-check` | Verify Postgres, task queue, GCP config and mail settings |

### The examiner app downloads its voice on first run

The Spell Bee Examiner speaks every word with [Piper](https://github.com/rhasspy/piper),
running on the laptop rather than in the cloud. Its binary and the
`en_GB-alan-medium` voice are 98 MB that never change, so they are fetched into
`apps/examiner/resources/piper/` rather than committed — a repository carrying
them would make every clone pay for them forever.

`pnpm --filter @extraschool/examiner dev` (and `build`) fetch them if they are
missing, so there is nothing to remember. To do it ahead of time:

```bash
pnpm --filter @extraschool/examiner fetch:piper
```

There is no fallback voice. Without these files the app runs but says nothing,
which is why the fetch is part of `dev` and `build` rather than a setup step.

### Local ports are deliberately unusual

Postgres is on **15432**, bound to `127.0.0.1` only.

Developer machines accumulate database instances, and the dangerous failure is not
a refused connection — it is silently querying another project's database. This
machine already had Postgres on 5432 and 5433 when the stack was first brought
up. `make dev-check` asserts that the server answering is genuinely ours
(Postgres 16, with our extensions), not merely that *something* replied.

There is no cache or broker container. Production has no Memorystore
(ADR 0007); background work is Cloud Tasks, which runs inline locally.

Cloud Storage, Vertex AI and Cloud TTS are **not** containerised. They come from a
real GCP dev project (`xtraschool-513706`) so that signed URLs, IAM and model
behaviour are exercised from day one. Run `gcloud auth application-default
login` once; until then `make dev-check` reports credentials as unconfigured.

## Layout

| Path | What it is |
| --- | --- |
| `apps/api/` | FastAPI application (SH-011 onwards) |
| `apps/web/` | Talent Portal, React 19 + Vite. Shell and Modules built (PT-047); see its README. |
| `apps/examiner/` | Spell Bee Examiner, Electron 33 (EX-001 onwards) |
| `packages/core/` | Pure Python domain logic — rubric resolution, scoring maths, ranking, slicing. 90% coverage gate. |
| `packages/ui/` | Shared design system, used by the portal and the Electron renderer |
| `packages/api-client/` | TypeScript client generated from OpenAPI. Generated code — never hand-edited. |
| `infra/` | docker-compose, Terraform, Cloud Run definitions, Alembic migrations, repo scripts |
| `docs/ONBOARDING.md` | Getting it running on a new machine, and the things that have actually gone wrong |
| `docs/DEVELOPMENT.md` | Architecture, GCP services, backend conventions, schema, frontend, Electron, security, testing, CI/CD, delivery plan, acceptance criteria |
| `docs/DESIGN.md` | Design principles, tokens and components, screen-by-screen specs, microcopy rules |
| `docs/ADRs/` | Architecture decision records |
| `TASKS.xlsx` | Task plan: Overview, Shared, Portal, Examiner sheets — ID, phase, epic, task, acceptance, priority, estimate, sprint, owner, status, dependencies |
| `prototype/` | Working HTML prototypes that define expected behaviour. **Do not port their code.** |
| `assets/logo.png` | ExtraSchool logo |

## Build order

The portal has **two modules: Evaluation and Spell Bee**. Spell Bee ships
first, end to end, before any Evaluation work starts — its module in the portal,
then the desktop app that syncs from it, then the release.

The order is not a preference. The Spell Bee module is what the examiner app
authenticates against, syncs words from and uploads sessions to, so the desktop
app cannot be built or tested until it exists.

| Phase | Weeks | What |
| --- | --- | --- |
| 0 | 1–5 | Foundation: repo, GitHub CI/CD, GCP via Terraform, design system, auth, SMTP mailer, roles, audit, jobs |
| 1 | 6–7 | **Spell Bee module** inside the portal — the half the desktop app talks to |
| 2 | 8–11 | Spell Bee Examiner desktop app — syncs from the module above |
| 3 | 12–14 | **Spell Bee v1 production release** |
| 4–8 | 15–28 | **Evaluation module**: foundation, handwriting, drawing, reports, pilot |

## Settled decisions

- **Hosting is Google Cloud**, asia-south1 throughout. Outside GCP only where unavoidable: GitHub (source, CI, releases, installers), Sentry, and the SMTP host.
- **Deployment is GitHub Actions → Cloud Run** over Workload Identity Federation. No service-account JSON key exists. There is no staging environment (removed December 2026): a merge to `main` runs the checks, and production deploys on a `v*` tag. Desktop installers publish to GitHub Releases, which is also the auto-update feed.
- **Local development is hybrid**: Postgres in docker-compose, real GCP project for Cloud Storage and Vertex AI. Background jobs run inline; there is no broker. Cloud TTS is no longer used — word audio comes from Piper on the examiner's laptop (ADR 0010).
- **Examiner sign-in is email + OTP over SMTP.** No SMS provider, no DLT registration. **Examiners sign themselves up** (ADR 0009): asking for a code at an unclaimed address creates the account and grants `examiner`. It only ever creates, so an address that already belongs to somebody is never escalated, and `EXAMINER_SELF_SIGNUP=false` restores organiser-created accounts. The trade is that the Spell Bee word list is readable by anyone who signs up.
- **The examiner app never hosts or joins a call.** Examiners run their own Teams or Zoom call and share their screen. The content-protected overlay is therefore the feature the product rests on.
- **The desktop app is Windows only, and the installer is unsigned.** 30–50 examiners a year, and Microsoft documents that no certificate removes the SmartScreen prompt at that volume, so examiners click *More info → Run anyway*. `SH-022`'s training covers the dialog. It needs **Windows 10 version 2004 (build 19041)** or later: below that `setContentProtection` degrades to a black rectangle in the shared screen rather than hiding, so the app refuses to start a session.
- **TypeScript is held at 6.x.** TypeScript 7 is out, but `typescript-eslint` still caps at `<6.1.0`; upgrading would silently disable type-aware linting, including `no-floating-promises`. Move when typescript-eslint supports it.

## Progress

**36 of 94 tasks done.** Spell Bee is the live front: the examiner app is 13 of
19, the portal has its Words API, and the Evaluation module has not started.

| Sheet | Done | Open |
| --- | --- | --- |
| Shared | 12 of 26 | Storage, observability, CD, audit |
| Portal | 7 of 49 | The users screen, the sessions report, evaluations |
| Examiner | 17 of 19 | Verification and the pilot |

### Shared foundation

| Task | State |
| --- | --- |
| `SH-001` Monorepo scaffold | Done — layout, ruff/ESLint/Prettier/tsc, pre-commit, PR template, ADRs |
| `SH-002` Local dev stack | Done — docker-compose, extensions, `.env.example`, `dev-check`, make targets |
| `SH-003` GitHub repo and CI | Done — `.github/workflows/ci.yml`. Branch protection still to set on GitHub. |
| `SH-004` GCP and Terraform | Done — three roots. bootstrap + platform applied; `env` pending. |
| `SH-009` Design system | Done — tokens and 11 primitives in `packages/ui`. Still not seen in a browser; `SH-010` adds screenshots. |
| `SH-011` FastAPI skeleton | Done — layering, envelope, RFC 7807, request id, Alembic |
| `SH-012` Pagination and filtering | Done — keyset helper, sort whitelist with an id tiebreaker, fingerprinted cursor, 71 tests |
| `SH-013` Auth: email/password sessions | Done — Argon2id, Postgres sessions, CSRF, rate limits, reset links, `make seed` |
| `SH-016` Background jobs | Done — `TaskQueue` port, inline locally, Cloud Tasks deployed, OIDC-verified handlers |
| `SH-024` Transactional email | Done — SMTP over 587/465, templated OTP and reset mail, suppression list |
| `SH-018` TypeScript client generation | Done — `make api-client`, committed `openapi.json`, drift check in CI |
| `SH-014` Roles and grants | Done — `role_grants`, one privilege matrix, `require(permission)` on every words endpoint. **The matrix is derived, not copied from the spec — it needs checking.** |

### Portal

| Task | State |
| --- | --- |
| `PT-038` Words API | Done — CRUD, soft delete, trigram search, version sequence driven by a Postgres trigger |
| `PT-048` Words Excel import/export | Done — lenient headers, per-row reasons, dry run, round-tripping export |
| `PT-047` App shell and Modules page | Done — sign-in, header, Modules with live counts, role guards, toasts, error boundary |
| `PT-040` Spell Bee screen | Done — word table, add, edit, remove, Excel import/export, play |
| `PT-001` Users and privileges API | Done — nine endpoints, admin only. No password is ever generated: new accounts are emailed a link. |
| `PT-041` Examiner users and devices | Done — OTP, device revoke, token rotation. **The desktop client's own conformance suite passes 7/7 against this API**, and found three bugs in it. |
| `PT-042` Examiner sync and session endpoints | Done — sync deltas, status poll, idempotent session upload. Landed early: ADR 0010 removed the `SH-017` → `PT-039` dependency. |
| `PT-042` Examiner sync and session endpoints | Backlog — same; `scripts/fake-portal.mjs` stands in |

### Spell Bee Examiner

Fourteen done: app shell, secure storage and SQLite, email + OTP sign-in, word
sync, new-words indicator, word list, session setup, exam engine, student
stage, audio with offline cache, screen-share pre-flight, **the examiner
card**, summary and upload, crash reporting and logs.

| Task | State |
| --- | --- |
| `EX-019` Content-protection spike | Done — **Teams and Zoom both verified on build 26200.** Teams was toggled mid-share with a second participant watching; Zoom confirmed the same day. The question the spike existed to answer is answered. |
| `EX-010` Examiner overlay window | Done — its own frameless window, protection set before first paint, H from either window, pop-out to a second screen. **Never yet seen on a real screen share** — that is `EX-018`. |
| `EX-013` Installers and auto-update | Done — `examiner-v*` tag → draft release. **No installer built yet**: the local build needs Visual Studio Build Tools, so the first tag push is the first proof. |
| `EX-015` Playwright-Electron smoke | Done — 8 Playwright-Electron tests incl. a full offline run, plus `docs/MANUAL-TEST.md`. Found and fixed a first-use bug that disabled *Set up a session* after the first sync. |
| `EX-018` Teams and Zoom verification | **Next**, 2d — unblocked; repeats the spike against the shipping installer |
| `EX-016` Live pilot sessions | Backlog, 3d — blocked on `EX-015`, `EX-018` |

Five days remain on the desktop app, and no coding among them. Known gaps inside the done work, all
recorded in `TASKS.xlsx`: the sync engine has never run in a real Electron
process, `EX-011`'s "flag for regeneration" is local only because no portal
endpoint owns it, `EX-014`'s *Send logs* saves a file that nothing uploads, and
`EX-017` shipped without an output-device picker.

### What CI can and cannot do

The Docker build still waits for a Dockerfile (`SH-023`) and reports a notice
rather than passing silently.

The OpenAPI drift check is live as of `SH-018`. It regenerates
`packages/api-client` and fails if the result differs from what is committed,
so a changed endpoint and its client land in the same pull request. Run
`make api-client` after touching the API.

Still to do by hand on GitHub: branch protection on `main` (PR + 1 review +
green checks), real team slugs in `.github/CODEOWNERS`, and secret scanning with
push protection.

## Suggested next prompt for Claude Code

The examiner app is the critical path, and one unanswered question gates four
days of it:

> Run the `EX-019` spike in `spikes/ex-019-content-protection` and fill in rows
> 2–10 of its README — Teams and Zoom, live share, share preview, recording and
> a second display. Test Zoom first: it is native and the most likely to differ.
> Then implement `EX-010` from TASKS.xlsx. Ask before changing any settled
> decision.

### Cost

The whole platform runs at about **Rs 1,270/month** in production and
**Rs 60/month** during development, GST included. Cloud SQL is 95% of that;
everything else together is Rs 50. `python infra/scripts/gcp_prices.py` prints
live Mumbai prices from the Cloud Billing Catalog API — read it before changing
any instance size.
