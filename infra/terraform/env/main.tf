# Per-environment resources. Applied once per environment, each with its own
# state prefix and its own .tfvars:
#
#   terraform init -backend-config=staging.backend.hcl
#   terraform apply -var-file=staging.tfvars
#
# Staging and production live in one project (ADR 0006), so separation here is
# by name prefix and by IAM granted on individual resources — never at project
# level, which would cross the boundary.

terraform {
  required_version = ">= 1.9"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.10"
    }
    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 8.10"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }
  backend "gcs" {
    # bucket and prefix come from -backend-config=<env>.backend.hcl
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

# Firebase Hosting resources exist only in the beta provider. Unused unless
# enable_runtime is set.
provider "google-beta" {
  project = var.project_id
  region  = var.region
}

# The project *number*, which is not the project id and cannot be derived
# from it. Cloud Run's deterministic hostname is built from it below.
data "google_project" "this" {
  project_id = var.project_id
}

data "terraform_remote_state" "platform" {
  backend = "gcs"
  config = {
    bucket = var.state_bucket
    prefix = "platform"
  }
}

locals {
  prefix = "es-${var.environment}"

  # <site>.web.app is a global namespace, so the project id is in the name to
  # keep it unique. Override with var.hosting_site_id if it is already taken.
  hosting_site_id = coalesce(
    var.hosting_site_id != "" ? var.hosting_site_id : null,
    "${var.project_id}-${var.environment}",
  )

  # Where Cloud Tasks calls back to run a job, and the OIDC audience the
  # handler then requires the token to carry.
  #
  # This cannot be google_cloud_run_v2_service.api.uri. The service reads the
  # value as its own environment variable, so referencing the attribute would
  # make the resource depend on itself and Terraform would refuse the graph.
  #
  # Cloud Run serves every service on two hostnames: the older
  # <service>-<hash>-<region-code>.a.run.app, whose hash is assigned at
  # creation and so is unknowable in advance, and this one, which is composed
  # entirely of values we already hold. Both were verified to answer before
  # this was written.
  api_base_url = "https://${local.prefix}-api-${data.google_project.this.number}.${var.region}.run.app"

  # Which GitHub identity may deploy this environment. Staging trusts any push
  # that reached main; production trusts only a job running in the `production`
  # GitHub Environment, which only v* tags may use. Both are already
  # narrowed to this repository by the provider's attribute_condition.
  pool = data.terraform_remote_state.platform.outputs.workload_identity_pool_name

  deploy_principal = var.environment == "production" ? (
    "principalSet://iam.googleapis.com/${local.pool}/attribute.environment/production"
    ) : (
    "principalSet://iam.googleapis.com/${local.pool}/attribute.ref/refs/heads/main"
  )

  # Secret containers. Values are never in Terraform — see the README — except
  # the database password, which is generated below so that no human sees it.
  secret_names = [
    "secret-key",
    "smtp-password",
    "sentry-dsn",
  ]
}

# ------------------------------------------------------------- identities

resource "google_service_account" "deploy" {
  project      = var.project_id
  account_id   = "${local.prefix}-deploy"
  display_name = "GitHub Actions deploy — ${var.environment}"
  description  = "Federated from GitHub. No key exists; see ADR 0004."
}

resource "google_service_account" "api" {
  project      = var.project_id
  account_id   = "${local.prefix}-api"
  display_name = "Cloud Run api runtime — ${var.environment}"
}

# The GitHub -> GCP trust, narrowed to this environment.
resource "google_service_account_iam_member" "deploy_federation" {
  service_account_id = google_service_account.deploy.name
  role               = "roles/iam.workloadIdentityUser"
  member             = local.deploy_principal
}

# Deploying a Cloud Run revision that runs *as* the api account requires
# permission to act as it. Granted on that one account, not project-wide.
resource "google_service_account_iam_member" "deploy_acts_as_api" {
  service_account_id = google_service_account.api.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deploy.email}"
}

# Terraform changing the service or the migration job -- an environment
# variable, a secret, a limit -- is also "acting as" the account they run as,
# and Google checks it on every update, not only on create. The first applies
# ran from a laptop as an owner, so nothing missed this until CI's apply tried
# to add the Gemini settings and Cloud Run refused it (iam.serviceAccounts.
# actAs denied on es-staging-api). Same narrowing as the deploy account: this
# one account, not project-wide. es-terraform is created in platform/.
resource "google_service_account_iam_member" "terraform_acts_as_api" {
  service_account_id = google_service_account.api.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:es-terraform@${var.project_id}.iam.gserviceaccount.com"
}

# Signing GCS URLs from Cloud Run without a key: the runtime account signs
# blobs as itself through the IAM Credentials API. This grant is what makes
# "no service-account keys" possible for presigned uploads and downloads.
resource "google_service_account_iam_member" "api_signs_as_itself" {
  service_account_id = google_service_account.api.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_service_account.api.email}"
}

# Push images. Scoped to the shared repository resource, not the project.
resource "google_artifact_registry_repository_iam_member" "deploy_push" {
  project    = var.project_id
  location   = var.region
  repository = "containers"
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_artifact_registry_repository_iam_member" "api_pull" {
  project    = var.project_id
  location   = var.region
  repository = "containers"
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.api.email}"
}

# ---------------------------------------------------------------- storage

# Sheets, generated word audio and exports. Regional Mumbai at $0.023/GiB —
# multi-region costs more and buys nothing when every user is in India.
resource "google_storage_bucket" "media" {
  project  = var.project_id
  name     = "${var.project_id}-${var.environment}-media"
  location = var.region

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # Nothing is served from here directly. The API hands out presigned URLs, so
  # the bucket itself is never public and CORS is only for direct browser
  # uploads of answer sheets.
  cors {
    origin          = var.cors_origins
    method          = ["GET", "PUT", "HEAD"]
    response_header = ["Content-Type", "Content-MD5"]
    max_age_seconds = 3600
  }

  # Scratch space for in-progress uploads, cleaned up so storage does not
  # creep upward year after year.
  #
  # `exports/` was here too and has been removed, because SH-017 settled the
  # key scheme and nothing is written there: an export lives at
  # evaluations/{id}/exports/{id}.xlsx, under the evaluation it is a copy of,
  # so that deleting one evaluation's data takes its exports with it. A
  # lifecycle prefix cannot match the middle of a path, so this rule was
  # quietly matching nothing. Ageing exports out is SH-008's job, along with
  # the rest of retention; word audio under words/ is likewise not covered.
  lifecycle_rule {
    condition {
      age            = 30
      matches_prefix = ["tmp/"]
    }
    action {
      type = "Delete"
    }
  }

  versioning {
    enabled = var.environment == "production"
  }

  force_destroy = var.environment != "production"
}

resource "google_storage_bucket_iam_member" "api_media" {
  bucket = google_storage_bucket.media.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.api.email}"
}

# Word recordings, served to the examiner app without a signature.
#
# A second bucket rather than a prefix in the one above, because the two
# hold different things and need opposite answers to the same question. The
# media bucket keeps `public_access_prevention = "enforced"` and holds
# photographs of children's work; relaxing that for one prefix would relax
# it for every object in there, and the next mistake would be an answer
# sheet. A separate bucket cannot make that mistake.
#
# What is in here is synthetic speech of dictionary words, generated once
# and byte-identical on every laptop in the country.
#
# This exists because signing was the entire cost of a sync. Each presigned
# URL is a round trip to IAM -- there is no private key to sign with locally
# (ADR 0004) -- and a full word list is 12,485 of them: about twenty minutes
# before a laptop had downloaded a single recording, and long enough that
# every URL signed early had expired before it was used.
resource "google_storage_bucket" "words" {
  project  = var.project_id
  name     = "${var.project_id}-${var.environment}-words"
  location = var.region

  uniform_bucket_level_access = true

  # Deliberately not "enforced": the public binding below is the point of
  # this bucket. It is the only bucket in the project that is readable
  # without credentials, and it is the only one holding nothing personal.
  public_access_prevention = "inherited"

  # No versioning. Regeneration writes a new object -- the key carries the
  # hash of the text that was spoken -- so an old recording is never
  # overwritten and there is no previous version to keep.

  force_destroy = var.environment != "production"
}

# Readable by anyone who already knows an object's name, and by nobody for
# the purpose of finding out what the names are.
#
# legacyObjectReader, NOT objectViewer. objectViewer carries
# storage.objects.list, which would turn this bucket into a public index of
# the national word bank -- every word id, and a recording of each one.
# legacyObjectReader grants storage.objects.get alone.
#
# So a recording can only be fetched by someone who already has the word's
# UUID, and UUIDs come from the authenticated API. The key is
# words/{word_id}/{sha256 of the spoken text}.mp3: the hash is computable by
# anyone who knows the word, the id is not guessable, and the bucket will
# not tell you either one.
#
# Gated, because granting it is not this project's decision to make. The
# organization runs Domain Restricted Sharing
# (constraints/iam.allowedPolicyMemberDomains, inherited from the org and
# restricted to one customer id), and allUsers is not a member of it, so
# this binding comes back as:
#
#     Error 412: One or more users named in the policy do not belong to a
#     permitted customer., conditionNotMet
#
# Ungated, that failure lands on every push, because staging applies from
# CI. Behind the flag the bucket is still created and the API still signs,
# and the binding is only attempted once somebody has arranged the
# exception and turned it on deliberately.
resource "google_storage_bucket_iam_member" "words_public" {
  count = var.serve_word_audio_publicly ? 1 : 0

  bucket = google_storage_bucket.words.name
  role   = "roles/storage.legacyObjectReader"
  member = "allUsers"
}

resource "google_storage_bucket_iam_member" "api_words" {
  bucket = google_storage_bucket.words.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.api.email}"
}

# ---------------------------------------------------------------- secrets

resource "google_secret_manager_secret" "app" {
  for_each = toset(local.secret_names)

  project   = var.project_id
  secret_id = "${local.prefix}-${each.value}"

  replication {
    # Pinned to Mumbai rather than automatic: every user is in India and the
    # data should not leave the country by default.
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
}

resource "google_secret_manager_secret_iam_member" "api_reads" {
  for_each = google_secret_manager_secret.app

  project   = var.project_id
  secret_id = each.value.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}

# The database password is the one value Terraform holds, so that nobody has
# to. It lands in state — which is why the state bucket enforces uniform
# access, blocks public access and keeps versions.
resource "random_password" "db" {
  length  = 32
  special = false # avoids quoting problems in connection strings and psql
}

resource "google_secret_manager_secret" "db_password" {
  project   = var.project_id
  secret_id = "${local.prefix}-db-password"

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
}

resource "google_secret_manager_secret_version" "db_password" {
  secret      = google_secret_manager_secret.db_password.id
  secret_data = random_password.db.result
}

resource "google_secret_manager_secret_iam_member" "api_reads_db_password" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.db_password.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api.email}"
}

# ----------------------------------------------------------------- outputs

output "deploy_service_account" {
  value       = google_service_account.deploy.email
  description = "service_account input to google-github-actions/auth."
}

output "api_service_account" {
  value = google_service_account.api.email
}

output "media_bucket" {
  value = google_storage_bucket.media.name
}

output "words_bucket" {
  value       = google_storage_bucket.words.name
  description = "Public, read-only, word recordings. Nothing personal goes here."
}

output "workload_identity_provider" {
  value       = data.terraform_remote_state.platform.outputs.workload_identity_provider
  description = "Repeated here so a workflow needs only this environment's outputs."
}
