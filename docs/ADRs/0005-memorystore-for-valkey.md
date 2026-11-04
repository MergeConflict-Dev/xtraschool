# 5. Use Memorystore for Valkey, reached over Direct VPC egress

Date: 2026-11-04
Status: **Superseded by [ADR 0007](0007-cloud-tasks-over-celery.md)**

## Context

One in-memory store does three jobs: portal sessions, the Celery broker, and the
cache for folder trees, rubric resolution and human-check slices. The plan named
"Memorystore for Redis" without distinguishing between the Memorystore products
Google now offers.

Redis changed its licence in 2024. Valkey is the BSD-licensed fork that followed,
and Memorystore for Valkey is available in asia-south1. It is wire-compatible:
`redis-py` and Celery's redis broker connect to it unchanged, so the choice costs
nothing in application code.

Separately, and more importantly, Memorystore instances have private IPs inside a
VPC and no public endpoint. Cloud Run reaches them only through Direct VPC egress
or a Serverless VPC Access connector. Nothing in the original plan accounted for
this, and it blocks the first deploy rather than degrading it.

## Decision

Use **Memorystore for Valkey** in asia-south1. Reach it with **Direct VPC egress**
from both the `api` service and the Cloud Run Jobs that run Celery workers, rather
than a Serverless VPC Access connector.

Production runs with a replica and automatic failover. Staging does not. Local
development uses a `valkey/valkey` container, matching production rather than
substituting Redis.

No AOF persistence initially.

## Consequences

- No application code changes, now or if the decision is revisited.
- Direct VPC egress needs no connector instances to size, pay for or maintain,
  unlike the older Serverless VPC Access approach.
- The VPC requirement lands in SH-004 where it belongs, instead of surfacing as a
  connection timeout on the first staging deploy.
- Cluster mode has no `SELECT`, so the three jobs cannot be separated into logical
  databases if the instance is clustered. Confirm this while writing the Terraform;
  the fallback is key prefixes, which is not a hardship.
- Without AOF, a failover drops queued tasks. Acceptable: every Celery task carries
  an idempotency key and can be re-enqueued, and a dropped session means signing in
  again. Revisit if a task is ever added that cannot be replayed safely.
- Committed-use discounts are 20% for one year and 40% for three. Worth taking once
  the instance size settles after the pilot, not before.

## Superseded

2026-11-04, the same day. Spell Bee runs **once a year** with light traffic. The
cheapest Memorystore node in Mumbai, `CUSTOM_PICO`, is $0.032/hour — $23.36 a
month, $280 a year, billed continuously for a cache that is idle eleven months
of the twelve. That is more than the database costs.

Nothing in the reasoning above was wrong. It answered "which in-memory store,
and how does Cloud Run reach it" correctly. It never asked whether the workload
needs one at all, and at this volume it does not: sessions fit in a Postgres
table, there is nothing worth caching, and Cloud Tasks replaces the Celery
broker inside its free tier.

Dropping Memorystore also removes the VPC, the Private Service Connect policy
and Direct VPC egress — the failure mode this ADR was largely written to warn
about. See [ADR 0007](0007-cloud-tasks-over-celery.md).
