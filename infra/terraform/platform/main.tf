# Project-wide foundations: enabled APIs, the image registry, the GitHub
# identity federation and the budget. Applied once — not once per environment.
#
# Staging and production share this project (ADR 0006), so these resources are
# deliberately in their own state file. A `terraform destroy` in env/ must not
# be able to take the GitHub trust or the image registry with it.

terraform {
  required_version = ">= 1.9"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.10"
    }
  }
  backend "gcs" {
    # bucket comes from -backend-config=backend.hcl
    prefix = "platform"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

# ---------------------------------------------------------------- variables

variable "project_id" {
  type    = string
  default = "xtraschool-513706"
}

variable "project_number" {
  type        = string
  default     = "866045239944"
  description = "Needed verbatim in the workload identity principalSet strings."
}

variable "region" {
  type    = string
  default = "asia-south1"
}

variable "github_repository" {
  type    = string
  default = "MergeConflict-Dev/xtraschool"
}

variable "billing_account" {
  type    = string
  default = "01D683-B82138-919BDF"
}

variable "budget_amount_usd" {
  type        = number
  default     = 15
  description = <<-EOT
    Steady-state production is about $11.30/month (ADR 0007 and the Terraform
    README). $15 leaves room for an unremarkable month while still alerting
    within days if something starts billing by the hour that should not be.
  EOT
}

variable "alert_emails" {
  type        = list(string)
  default     = ["hello@mergeconflict.in"]
  description = <<-EOT
    Who hears about budget overruns. The project mailbox, deliberately, not a
    personal or employer address — an alert that reaches one person's inbox
    stops working the day that person changes jobs.
  EOT
}

variable "manage_budget" {
  type        = bool
  default     = true
  description = <<-EOT
    Budgets are created against the billing account, not the project, so this
    needs roles/billing.costsManager on the billing account. Set false if the
    apply fails on permissions — losing the budget should not block everything
    else, but do come back and fix it.
  EOT
}

# ------------------------------------------------------------------- APIs

locals {
  # Deliberately short. No compute.googleapis.com, no servicenetworking, no
  # networkconnectivity: there is no VPC, because there is no Memorystore
  # (ADR 0007). Enabling the compute API is also the slow one, so not needing
  # it keeps a first apply to a couple of minutes.
  services = [
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "sts.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "serviceusage.googleapis.com",
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "sqladmin.googleapis.com",
    "cloudtasks.googleapis.com",
    "cloudscheduler.googleapis.com",
    "storage.googleapis.com",
    "aiplatform.googleapis.com",
    "texttospeech.googleapis.com",
    "firebase.googleapis.com",
    "firebasehosting.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "cloudtrace.googleapis.com",
    "billingbudgets.googleapis.com",
  ]
}

resource "google_project_service" "enabled" {
  for_each = toset(local.services)

  project = var.project_id
  service = each.value

  # Turning an API off can destroy resources that depend on it, and Terraform
  # cannot see that damage coming. Disabling is always a deliberate, manual act.
  disable_on_destroy         = false
  disable_dependent_services = false
}

# -------------------------------------------------------- image registry

resource "google_artifact_registry_repository" "containers" {
  project       = var.project_id
  location      = var.region
  repository_id = "containers"
  format        = "DOCKER"
  description   = "api and web images. Promoted by digest from staging to production, never rebuilt."

  # Images are the one thing here that grows without bound, at $0.10/GiB/month.
  # Storage is cheap but not free, and nothing needs last year's builds.
  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "keep-recent-releases"
    action = "KEEP"
    most_recent_versions {
      keep_count = 10
    }
  }

  cleanup_policies {
    id     = "delete-untagged"
    action = "DELETE"
    condition {
      tag_state  = "UNTAGGED"
      older_than = "604800s" # 7 days
    }
  }

  depends_on = [google_project_service.enabled]
}

# ------------------------------------------- GitHub Workload Identity Federation

# No service-account JSON key exists anywhere in this project (ADR 0004).
# GitHub Actions presents an OIDC token; GCP exchanges it for a short-lived
# access token. The only value stored in GitHub is the provider path below,
# which is not a secret.

resource "google_iam_workload_identity_pool" "github" {
  project                   = var.project_id
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  description               = "Federated identity for ${var.github_repository}"

  depends_on = [google_project_service.enabled]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = var.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-oidc"
  display_name                       = "GitHub OIDC"

  # Without this condition ANY GitHub repository on earth could exchange a
  # token for credentials in this project. It is the single most important
  # line in this file. The repository is pinned here; each environment's
  # deploy account narrows it further by ref or environment, in env/.
  attribute_condition = "assertion.repository == '${var.github_repository}'"

  attribute_mapping = {
    "google.subject"             = "assertion.sub"
    "attribute.repository"       = "assertion.repository"
    "attribute.repository_owner" = "assertion.repository_owner"
    "attribute.ref"              = "assertion.ref"
    "attribute.environment"      = "assertion.environment"
  }

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

# ------------------------------------------------------------------ budget

resource "google_monitoring_notification_channel" "email" {
  for_each = var.manage_budget ? toset(var.alert_emails) : toset([])

  project      = var.project_id
  display_name = "Budget alerts — ${each.value}"
  type         = "email"
  labels = {
    email_address = each.value
  }

  depends_on = [google_project_service.enabled]
}

resource "google_billing_budget" "project" {
  count = var.manage_budget ? 1 : 0

  billing_account = var.billing_account
  display_name    = "ExtraSchool — ${var.project_id}"

  budget_filter {
    projects = ["projects/${var.project_number}"]
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(var.budget_amount_usd)
    }
  }

  # 50% and 90% are warnings. The forecasted rule is the one that actually
  # helps: it fires when the *projected* month-end total crosses the budget,
  # which is days earlier than the actual spend would.
  threshold_rules {
    threshold_percent = 0.5
  }
  threshold_rules {
    threshold_percent = 0.9
  }
  threshold_rules {
    threshold_percent = 1.0
  }
  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "FORECASTED_SPEND"
  }

  all_updates_rule {
    monitoring_notification_channels = [
      for c in google_monitoring_notification_channel.email : c.id
    ]
    disable_default_iam_recipients = false
  }
}

# ----------------------------------------------------------------- outputs

output "workload_identity_pool_name" {
  value       = google_iam_workload_identity_pool.github.name
  description = "projects/<number>/locations/global/workloadIdentityPools/github"
}

output "workload_identity_provider" {
  value       = google_iam_workload_identity_pool_provider.github.name
  description = "Set as the workload_identity_provider input to google-github-actions/auth. Not a secret."
}

output "artifact_registry" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.containers.repository_id}"
}

# --------------------------------------------------- Terraform's own identity

# Terraform creates service accounts, IAM bindings, databases and buckets, so
# it genuinely needs project-level authority. ADR 0006 bans project-level
# grants for *application* identities; this is the provisioning identity, and
# it is the documented exception.
#
# It is still narrower than Owner: it cannot read application data, cannot
# change the billing account, and cannot delete the project.
resource "google_service_account" "terraform" {
  project      = var.project_id
  account_id   = "es-terraform"
  display_name = "Terraform — CI provisioning"
  description  = "Used only by .github/workflows/terraform.yml. Federated; no key exists."
}

locals {
  terraform_roles = [
    "roles/serviceusage.serviceUsageAdmin",
    "roles/iam.serviceAccountAdmin",
    "roles/resourcemanager.projectIamAdmin",
    "roles/storage.admin",
    "roles/artifactregistry.admin",
    "roles/secretmanager.admin",
    "roles/cloudsql.admin",
    "roles/run.admin",
    "roles/cloudtasks.admin",
    # firebase.admin, not developAdmin: enabling Firebase on the project
    # (google_firebase_project) needs firebase.projects.update, and only
    # firebase.admin carries it — developAdmin has every Hosting permission
    # but not that one. roles/firebase.managementAdmin, which was here first,
    # does not exist at all; the apply rejected it.
    "roles/firebase.admin",
    "roles/monitoring.notificationChannelEditor",
  ]
}

resource "google_project_iam_member" "terraform" {
  for_each = toset(local.terraform_roles)

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.terraform.email}"
}

# Only a workflow running on main may provision. Pull requests from forks
# cannot reach this, and `plan` uses the same identity read-only.
resource "google_service_account_iam_member" "terraform_federation" {
  service_account_id = google_service_account.terraform.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

# Terraform keeps its own state, so it needs the bucket bootstrap/ created.
resource "google_storage_bucket_iam_member" "terraform_state" {
  bucket = "${var.project_id}-tfstate"
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.terraform.email}"
}

output "terraform_service_account" {
  value       = google_service_account.terraform.email
  description = "Set as the GCP_TERRAFORM_SERVICE_ACCOUNT repository variable."
}
