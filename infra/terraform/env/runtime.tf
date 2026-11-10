# Stage 2 — Cloud Run, Cloud Tasks and Firebase Hosting. Off by default.
#
# None of this bills while idle: Cloud Run scales to zero, and Cloud Tasks and
# Firebase Hosting sit inside their free tiers at this volume. It is staged
# only because there is no image to deploy until SH-023.

# ------------------------------------------------------------- task queue

resource "google_service_account" "tasks" {
  count = var.enable_runtime ? 1 : 0

  project      = var.project_id
  account_id   = "${local.prefix}-tasks"
  display_name = "Cloud Tasks caller — ${var.environment}"
  description  = "Mints the OIDC token Cloud Tasks presents when calling a job handler."
}

resource "google_cloud_tasks_queue" "default" {
  count = var.enable_runtime ? 1 : 0

  project  = var.project_id
  name     = "${local.prefix}-default"
  location = var.region

  # Sized for one event a year, not for steady throughput. The point of the
  # limits is to stop a retry storm turning into a Cloud Run bill, not to
  # extract throughput.
  rate_limits {
    max_dispatches_per_second = 10
    max_concurrent_dispatches = 5
  }

  # Retries are queue configuration rather than library code — one of the
  # reasons Cloud Tasks replaced Celery (ADR 0007). Five attempts over roughly
  # an hour covers a transient Vertex AI or SMTP failure without hammering a
  # service that is genuinely down.
  retry_config {
    max_attempts       = 5
    min_backoff        = "10s"
    max_backoff        = "600s"
    max_doublings      = 4
    max_retry_duration = "3600s"
  }
}

# ---------------------------------------------------------------- api

resource "google_cloud_run_v2_service" "api" {
  count = var.enable_runtime ? 1 : 0

  project  = var.project_id
  name     = "${local.prefix}-api"
  location = var.region

  deletion_protection = var.environment == "production"

  # Only Firebase Hosting's rewrite and Cloud Tasks reach this service, both
  # of which authenticate. It is not on the public internet.
  ingress = "INGRESS_TRAFFIC_ALL"

  template {
    service_account = google_service_account.api.email

    # Zero while nothing is happening. For eleven months of the year this
    # service costs nothing at all.
    scaling {
      min_instance_count = 0
      max_instance_count = var.max_instances
    }

    containers {
      image = var.api_image

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        # CPU only while a request is in flight, which is what keeps an idle
        # service free. Do not set this false without rereading the pricing.
        cpu_idle = true
      }

      env {
        name  = "ENVIRONMENT"
        value = var.environment
      }
      env {
        name  = "GCS_BUCKET"
        value = google_storage_bucket.media.name
      }
      env {
        name  = "TASK_QUEUE_BACKEND"
        value = "cloudtasks"
      }
      env {
        name  = "CLOUD_TASKS_QUEUE"
        value = var.enable_runtime ? google_cloud_tasks_queue.default[0].name : ""
      }
      env {
        name  = "CLOUD_TASKS_LOCATION"
        value = var.region
      }

      # SH-024. Without these the application falls back to the .eml sink and
      # writes mail into a container filesystem nobody reads -- accepted,
      # never sent, and nothing says so. SMTP_PASSWORD arrives separately as
      # a Secret Manager reference.
      env {
        name  = "SMTP_BACKEND"
        value = var.smtp_host == "" ? "sink" : "smtp"
      }
      env {
        name  = "SMTP_HOST"
        value = var.smtp_host
      }
      env {
        name  = "SMTP_USER"
        value = var.smtp_user
      }
      env {
        name  = "SMTP_FROM"
        value = var.smtp_from
      }
      env {
        name  = "CLOUD_TASKS_SERVICE_ACCOUNT"
        value = var.enable_runtime ? google_service_account.tasks[0].email : ""
      }

      dynamic "env" {
        for_each = var.enable_data ? [1] : []
        content {
          name  = "DB_CONNECTION_NAME"
          value = google_sql_database_instance.pg[0].connection_name
        }
      }

      # Secrets arrive as references, so no value is ever in the service
      # definition, in Terraform state, or in a deploy log.
      dynamic "env" {
        for_each = google_secret_manager_secret.app
        content {
          name = upper(replace(trimprefix(env.value.secret_id, "${local.prefix}-"), "-", "_"))
          value_source {
            secret_key_ref {
              secret  = env.value.secret_id
              version = "latest"
            }
          }
        }
      }

      env {
        name = "DB_PASSWORD"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.db_password.secret_id
            version = "latest"
          }
        }
      }
    }

    # The native Cloud SQL socket. This is what makes a VPC unnecessary.
    dynamic "volumes" {
      for_each = var.enable_data ? [1] : []
      content {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [google_sql_database_instance.pg[0].connection_name]
        }
      }
    }
  }

  lifecycle {
    # Terraform owns the service; CI owns what runs in it. Without this, every
    # apply would roll the image back to whatever var.api_image says and undo
    # the last deploy.
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]
  }
}

# Deploy revisions to this one service. Scoped to the service, so a staging
# deploy cannot touch production even though they share a project.
resource "google_cloud_run_v2_service_iam_member" "deploy" {
  count = var.enable_runtime ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.api[0].name
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deploy.email}"
}

# Cloud Tasks delivers a job by calling the service with an OIDC token.
resource "google_cloud_run_v2_service_iam_member" "tasks_invoke" {
  count = var.enable_runtime ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.api[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.tasks[0].email}"
}

# Firebase Hosting's rewrite calls the service on behalf of a browser, so the
# Firebase service agent needs to invoke it too.
resource "google_cloud_run_v2_service_iam_member" "firebase_invoke" {
  count = var.enable_runtime ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.api[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:firebase-app-hosting-compute@${var.project_id}.iam.gserviceaccount.com"
}

# The queue builds its OIDC tokens as this account, so it must be able to
# impersonate itself — the same pattern as signing GCS URLs without a key.
resource "google_service_account_iam_member" "tasks_self_impersonate" {
  count = var.enable_runtime ? 1 : 0

  service_account_id = google_service_account.tasks[0].name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_service_account.tasks[0].email}"
}

output "api_url" {
  value = var.enable_runtime ? google_cloud_run_v2_service.api[0].uri : null
}

output "task_queue" {
  value = var.enable_runtime ? google_cloud_tasks_queue.default[0].id : null
}
