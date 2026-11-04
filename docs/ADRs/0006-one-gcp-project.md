# 6. Run staging and production in one GCP project

Date: 2026-11-04
Status: Accepted

## Context

`docs/DEVELOPMENT.md` §7.5 describes two environments: pull requests plan
against staging, merges deploy to staging, version tags deploy to production
behind a required reviewer. The usual way to hold those apart is a GCP project
each, so that a mistake in staging cannot reach production data, quotas or IAM.

Only one project exists: `xtraschool-513706` (number `866045239944`, billing
account `01D683-B82138-919BDF`), in `asia-south1`. A second project is free —
GCP bills resources, not projects — but it doubles the Terraform to write and
review, the IAM to keep straight, and the things to remember at 2 a.m. before
an annual competition.

The deciding factor is the shape of the product. Spell Bee runs once a year.
There is one team. There will not be a busy staging environment running
alongside a busy production one; staging exists to prove a deploy works.

## Decision

**One project, two environments inside it**, separated by naming and IAM rather
than by project boundary.

Terraform is split into three roots so that the boundary is enforced by state,
not by discipline:

* `bootstrap/` — the GCS bucket holding everyone else's state. Local state,
  applied once.
* `platform/` — what exists regardless of environment: enabled APIs, Artifact
  Registry, the GitHub identity federation, the budget.
* `env/` — applied once per environment with its own state and its own
  `*.tfvars`: service accounts, buckets, secrets, database, Cloud Run services.

Every resource carries an `es-<environment>-` prefix. Each environment gets its
own deploy service account, and IAM is granted per resource, never at project
level. Production carries `deletion_protection` and `prevent_destroy`.

## Consequences

**What we accept.** Staging and production share a project quota, a budget, an
audit log and a blast radius. A sufficiently broad project-level IAM grant would
cross the boundary, so project-level grants are banned — if a future change
needs one, that is the moment to reconsider this ADR rather than make the
exception.

**What it buys.** One set of APIs to enable, one budget to watch, one place to
look. `terraform destroy` on staging cannot take the GitHub trust or the image
registry with it, because those live in a different state file.

**When to revisit.** The first time a staging deploy touches production data, or
the first time someone wants a third environment. Splitting later means moving
`env/` state and re-pointing the WIF bindings — real work, but bounded, and the
`es-<environment>-` prefix is there so that nothing has to be renamed.
