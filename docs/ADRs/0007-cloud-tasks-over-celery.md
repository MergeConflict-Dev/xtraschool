# 7. Cloud Tasks instead of Celery, and no in-memory store at all

Date: 2026-11-04
Status: Accepted
Supersedes: [ADR 0005](0005-memorystore-for-valkey.md)

## Context

The plan gave one in-memory store three jobs: the Celery broker, portal
sessions, and a cache. [ADR 0005](0005-memorystore-for-valkey.md) chose
Memorystore for Valkey and worked out how Cloud Run would reach it.

Then the usage pattern became clear. **Spell Bee runs once a year.** A few
hundred students over a couple of weeks, a few dozen examiners, and eleven
months of nothing. Prices for `asia-south1`, read from the Cloud Billing
Catalog API:

| | $/hour | $/year |
| --- | --- | --- |
| Memorystore Valkey `CUSTOM_PICO`, the cheapest node | 0.0320 | **280** |
| Cloud SQL Postgres Zonal Micro, the whole database | 0.0126 | 110 |

The cache cost more than the database, and billed continuously for a workload
that is idle most of the year. Hourly billing is the wrong shape for an annual
event, however small the instance.

Each of the three jobs has a replacement that costs nothing at this volume:

| Job | Replacement | Cost here |
| --- | --- | --- |
| Celery broker | **Cloud Tasks** pushing to a Cloud Run endpoint | free tier: 1M operations/month |
| Sessions | a Postgres table | $0 |
| Cache | nothing — there is nothing worth caching at this volume | $0 |

## Decision

**No Memorystore, no Redis, no Valkey — in production or locally.** Background
work goes through **Cloud Tasks**. Sessions live in Postgres. There is no cache
until a measurement says one is needed.

Cloud Scheduler replaces Celery beat; three jobs a month are free.

The application talks to a `TaskQueue` port, not to Cloud Tasks directly. Two
adapters: `CloudTasksQueue` in deployed environments, and `InlineQueue` locally,
which runs the handler synchronously in-process. Cloud Tasks has no official
emulator, and an inline runner is a better local experience than a fake broker —
a failing job fails in the test, with a stack trace, rather than in a worker log.

## Consequences

**What we lose.** Celery's workflow primitives — chords, groups, chained
callbacks — have no Cloud Tasks equivalent. The Evaluation module (phase 4
onward) scores batches of handwriting images, which is the one place that might
have wanted a chord to run a "batch finished" step. The replacement is a row
count: each task decrements a counter in Postgres and the last one triggers the
next step. That is more explicit, and it survives a worker dying, which an
in-memory chord does not.

We also lose Celery's ecosystem — Flower, retry decorators, familiar idioms.
Cloud Tasks gives retries, backoff, rate limiting, deduplication and scheduling
as queue configuration rather than library code, and failures appear in Cloud
Logging next to the request that caused them.

**What we gain beyond the money.** No VPC, no subnet, no Private Service Connect
policy, no Direct VPC egress, no Cloud NAT. ADR 0005 existed largely to warn
that Cloud Run cannot reach Memorystore without VPC egress and that this breaks
the first deploy. That failure mode is now gone, along with roughly 200 lines of
Terraform. Cloud Run reaches Cloud SQL over its native socket integration.

Workers stop being long-running processes waiting on a queue and become ordinary
HTTP handlers that Cloud Run scales from zero. Nothing is running at 3 a.m. in
July.

**What changes in the repo.** `docs/DEVELOPMENT.md` §2.3 and §4; `celery` and
`redis` leave the dependency list; the Valkey container leaves
`infra/docker-compose.yml`, `.env.example` and `infra/scripts/dev_check.py`.
The Valkey work in `SH-002` is reverted — about half a day, spent to avoid $280
a year and a VPC.

**When to revisit.** If Evaluation volume grows to where a real queue earns its
keep, or if a measured hot path wants a cache. Both are cheap to add later: the
`TaskQueue` port means a third adapter, not a rewrite.
