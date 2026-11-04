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
| `apps/web/` | Talent Portal, React 18 + Vite (PT-047 onwards) |
| `apps/examiner/` | Spell Bee Examiner, Electron 33 (EX-001 onwards) |
| `packages/core/` | Pure Python domain logic — rubric resolution, scoring maths, ranking, slicing. 90% coverage gate. |
| `packages/ui/` | Shared design system, used by the portal and the Electron renderer |
| `packages/api-client/` | TypeScript client generated from OpenAPI. Generated code — never hand-edited. |
| `infra/` | docker-compose, Terraform, Cloud Run definitions, Alembic migrations, repo scripts |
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
- **Deployment is GitHub Actions → Cloud Run** over Workload Identity Federation. No service-account JSON key exists. Staging deploys on merge to `main`; production deploys on a version tag with a required approval. Desktop installers publish to GitHub Releases, which is also the auto-update feed.
- **Local development is hybrid**: Postgres in docker-compose, real GCP project for Cloud Storage, Vertex AI and Cloud TTS. Background jobs run inline; there is no broker.
- **Examiner sign-in is email + OTP over SMTP.** No SMS provider, no DLT registration. Accounts are created by an organiser; there is no self-signup.
- **The examiner app never hosts or joins a call.** Examiners run their own Teams or Zoom call and share their screen. The content-protected overlay is therefore the feature the product rests on.
- **The desktop app is Windows only, and the installer is unsigned.** 30–50 examiners a year, and Microsoft documents that no certificate removes the SmartScreen prompt at that volume, so examiners click *More info → Run anyway*. `SH-022`'s training covers the dialog. Needs **Windows 10 build 19041+**: below that `setContentProtection` degrades to a black rectangle in the shared screen, so the app refuses to start a session. It needs **Windows 10 version 2004 (build 19041)** or later: below that `setContentProtection` degrades to a black rectangle in the shared screen rather than hiding, so the app refuses to start a session.

- **TypeScript is held at 6.x.** TypeScript 7 is out, but `typescript-eslint` still caps at `<6.1.0`; upgrading would silently disable type-aware linting, including `no-floating-promises`. Move when typescript-eslint supports it.

## Progress

| Task | State |
| --- | --- |
| `SH-001` Monorepo scaffold | Done — layout, ruff/ESLint/Prettier/tsc, pre-commit, PR template, ADRs |
| `SH-002` Local dev stack | Done — docker-compose, extensions, `.env.example`, `dev-check`, make targets |
| `SH-003` GitHub repo and CI | Done — `.github/workflows/ci.yml`. Branch protection still to set on GitHub. |
| `SH-004` GCP and Terraform | Done — three roots. bootstrap + platform applied; `env` pending. |
| `SH-011` FastAPI skeleton | Done — layering, envelope, RFC 7807, request id, Alembic |
| `SH-013` Auth: email/password sessions | Done — Argon2id, Postgres sessions, CSRF, rate limits, reset links, `make seed` |
| `SH-009` Design system | Done — tokens and 11 primitives in `packages/ui`. Not yet seen in a browser; `SH-010` adds screenshots. |
| `SH-010` Storybook and visual regression | Next |

Two things CI cannot do yet, by design: the OpenAPI drift check waits for the
FastAPI app (`SH-011`/`SH-018`) and the Docker build waits for a Dockerfile
(`SH-023`). Both jobs detect their own prerequisites and report a notice rather
than passing silently.

Still to do by hand on GitHub: branch protection on `main` (PR + 1 review + green
checks), real team slugs in `.github/CODEOWNERS`, and secret scanning with push
protection.

## Suggested next prompt for Claude Code

> Read README.md, docs/DEVELOPMENT.md and docs/DESIGN.md. Implement SH-009 from TASKS.xlsx: the packages/ui tokens and primitives from DESIGN.md §2, light and dark, with Storybook. Ask before changing any settled decision.

### Cost

The whole platform runs at about **Rs 1,270/month** in production and
**Rs 60/month** during development, GST included. Cloud SQL is 95% of that;
everything else together is Rs 50. `python infra/scripts/gcp_prices.py` prints
live Mumbai prices from the Cloud Billing Catalog API — read it before changing
any instance size.
