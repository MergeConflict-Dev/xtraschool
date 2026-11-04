# 4. Deploy from GitHub Actions to Cloud Run over Workload Identity Federation

Date: 2026-11-03
Status: Accepted

## Context

Source lives in GitHub; everything else runs on Google Cloud. The usual way to
join the two is a service-account JSON key stored as a repository secret. That key
is a long-lived credential with real production authority, sitting in a system
outside the project's security perimeter, which someone must remember to rotate.

## Decision

GitHub Actions authenticates to GCP through Workload Identity Federation over OIDC.
No service-account key is created. The only GCP value stored in GitHub is the
workload-identity provider path, which is not a secret.

Staging deploys on merge to `main`. Production deploys on a version tag, through a
GitHub Environment with a required reviewer, promoting the exact image digest that
was tested on staging rather than rebuilding it. Alembic migrations run as a Cloud
Run Job before traffic shifts. Rollback is routing traffic to the previous revision.

Desktop installers are built on GitHub's own Windows runners, signed (Azure Artifact Signing, not EV), and
published to GitHub Releases, which `electron-updater` reads directly as the update
feed.

## Consequences

- No long-lived cloud credential exists to leak or rotate.
- The artifact that reaches production is byte-identical to the one that passed
  staging, so "works on staging" means something.
- Installer hosting needs no separate infrastructure or CDN.
- GitHub becomes a hard dependency of the release path. An outage blocks deploys
  and desktop auto-updates, though not the running services.
