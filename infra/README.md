# infra

Everything that runs the platform but is not application code.

| Path | What lands here | Task |
| --- | --- | --- |
| `docker-compose.yml` | Postgres 16 for local development — no cache and no broker (ADR 0007). Storage, Vertex AI and TTS come from a real GCP **dev** project, not from stand-ins. | SH-002 |
| `terraform/` | The whole GCP estate in asia-south1: Cloud Run, Cloud Run Jobs, Cloud SQL (Zonal), GCS, Artifact Registry, Secret Manager, Cloud Tasks, Firebase Hosting, budgets and alerts. No Memorystore and no load balancer (ADRs 0007, 0008). State in GCS. | SH-004 |
| `cloudrun/` | Service and job definitions, including the migration job that runs before each traffic shift. | SH-023 |
| `migrations/` | Alembic. Forward-only, reviewed by two people. | SH-011 |
| `scripts/` | Repo tooling. `check_commit_msg.py` enforces conventional commits. | SH-001 |

## Rules

- **No service-account keys.** GitHub reaches GCP through Workload Identity
  Federation. Nothing in this repo should ever contain a `.json` credential —
  `.gitignore` and the `detect-private-key` and `gitleaks` pre-commit hooks all
  guard against it, but the rule matters more than the guards.
- **Secrets live in Secret Manager**, including the SMTP credentials. Terraform
  references them; it does not contain them.
- **Migrations are forward-only.** No down-migrations in production.
- Terraform runs `plan` on every pull request and `apply` on merge.
