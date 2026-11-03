# ExtraSchool Talent Platform

Monorepo root. Portal (web) and Spell Bee Examiner (desktop) over one FastAPI backend on Google Cloud.

## Getting started

Needs Node 22+, pnpm 10+, and [uv](https://docs.astral.sh/uv/). uv fetches Python 3.12 itself.

```bash
make setup          # uv sync + pnpm install + git hooks
make check          # everything CI runs: lint, typecheck, tests, format
```

Without `make`:

```bash
uv sync && pnpm install
uv run pre-commit install
uv run ruff check . && uv run pytest
pnpm run lint && pnpm run typecheck
```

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

**Spell Bee ships first**, end to end, before any Evaluation work starts.

| Phase | Weeks | What |
| --- | --- | --- |
| 0 | 1–5 | Foundation: repo, GitHub CI/CD, GCP via Terraform, design system, auth, SMTP mailer, roles, audit, jobs |
| 1 | 6–7 | Spell Bee portal module |
| 2 | 8–11 | Spell Bee Examiner desktop app |
| 3 | 12–14 | **Spell Bee v1 production release** |
| 4–8 | 15–28 | Evaluation: foundation, handwriting, drawing, reports, pilot |

## Settled decisions

- **Hosting is Google Cloud**, asia-south1 throughout. Outside GCP only where unavoidable: GitHub (source, CI, releases, installers), Sentry, and the SMTP host.
- **Deployment is GitHub Actions → Cloud Run** over Workload Identity Federation. No service-account JSON key exists. Staging deploys on merge to `main`; production deploys on a version tag with a required approval. Desktop installers publish to GitHub Releases, which is also the auto-update feed.
- **Local development is hybrid**: Postgres and Redis in docker-compose, real GCP dev project for Cloud Storage, Vertex AI and Cloud TTS.
- **Examiner sign-in is email + OTP over SMTP.** No SMS provider, no DLT registration. Accounts are created by an organiser; there is no self-signup.
- **The examiner app never hosts or joins a call.** Examiners run their own Teams or Zoom call and share their screen. The content-protected overlay is therefore the feature the product rests on.

- **TypeScript is held at 6.x.** TypeScript 7 is out, but `typescript-eslint` still caps at `<6.1.0`; upgrading would silently disable type-aware linting, including `no-floating-promises`. Move when typescript-eslint supports it.

## Progress

`SH-001` is done: monorepo scaffold, ruff + ESLint + Prettier + tsc, pre-commit with gitleaks and a conventional-commit hook, PR template, CODEOWNERS, ADRs 0001–0004.

Next: `SH-002` (docker-compose for Postgres and Redis, GCP dev project wiring) and `SH-003` (GitHub repo and CI workflow), then `SH-009` and `SH-004`.

## Suggested next prompt for Claude Code

> Read README.md, docs/DEVELOPMENT.md and docs/DESIGN.md. Implement SH-002 and SH-003 from TASKS.xlsx: docker-compose for Postgres 16 and Redis, a seed script, .env.example, and the GitHub Actions CI workflow (ruff, eslint, tsc, pytest, API tests on a Postgres service container, OpenAPI drift check, Docker build). Follow the conventions in §3 and the CI/CD design in §7.5. Ask before changing any settled decision.
