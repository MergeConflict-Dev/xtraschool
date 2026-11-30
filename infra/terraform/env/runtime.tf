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

  # Acting as the api account is checked on every update; see main.tf.
  depends_on = [google_service_account_iam_member.terraform_acts_as_api]

  project  = var.project_id
  name     = "${local.prefix}-api"
  location = var.region

  deletion_protection = var.environment == "production"

  # Reachable from the internet, because Firebase Hosting's rewrite arrives
  # as an anonymous caller and there is no way to make it do otherwise.
  # Cloud Tasks does authenticate, with an OIDC token.
  ingress = "INGRESS_TRAFFIC_ALL"

  # Skip the IAM check on invocation rather than granting roles/run.invoker to
  # allUsers. The two are equivalent in effect, and this one is the only one
  # available: this project sits under an organization whose
  # iam.allowedPolicyMemberDomains policy permits exactly one customer id, so
  # an allUsers binding is refused outright. Checked before writing this, not
  # discovered during an apply.
  #
  # What protects the service is the application. Every route requires a
  # session, and the login throttles in settings.py live in the application
  # rather than at the edge precisely because ADR 0008 dropped the load
  # balancer and Cloud Armor with it.
  invoker_iam_disabled = true

  template {
    service_account = google_service_account.api.email

    # A request may run 15 minutes, not the default 5. Background jobs are
    # requests (ADR 0007), and one scoring chunk waits on Gemini for up to
    # ~6.5 minutes at worst; cut off at 5, its claim was left behind and the
    # run stalled. Matches TASK_DISPATCH_DEADLINE_S, and TASK_CLAIM_LEASE_S
    # (960 s) is longer than both -- settings.py refuses to start otherwise.
    timeout = "900s"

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
          cpu = "1"
          # 1 GiB for the batch reader (PT-012): it holds a scanned PDF of
          # up to 200 MB in memory while pdfium renders it a page at a time.
          # Billed per second of request like the CPU, so the extra half
          # costs nothing while the service is idle.
          memory = "1Gi"
        }
        # CPU only while a request is in flight, which is what keeps an idle
        # service free. Do not set this false without rereading the pricing.
        cpu_idle = true
        # Extra CPU while an instance starts, and only then. With the
        # service at zero, the first visitor after a quiet spell waits for
        # Python to import the app: measured at ~7 s on staging, behind a
        # blank page. The boost is billed for those seconds alone.
        startup_cpu_boost = true
      }

      env {
        name  = "ENVIRONMENT"
        value = var.environment
      }
      # Firebase Hosting forwards exactly one cookie to a Cloud Run rewrite,
      # and it must be named `__session`. Every other cookie is stripped from
      # the request before the backend sees it.
      #
      # This is not a preference, it is the price of ADR 0008: the portal
      # calls /api on its own origin and Hosting proxies it, which is what
      # keeps the cookie first-party. With the default `es_session`, sign-in
      # appeared to work -- Set-Cookie travels back to the browser fine --
      # and then every authenticated read returned 401, because the cookie
      # could not travel the other way. A signed-in portal showing no data.
      #
      # Only the session cookie needs this. The CSRF cookie is never read
      # server-side: `_check_csrf` compares the X-CSRF-Token *header* against
      # the token on the session row, and headers are forwarded untouched.
      #
      # Local development keeps `es_session`, since nothing proxies there.
      env {
        name  = "SESSION_COOKIE_NAME"
        value = "__session"
      }
      env {
        name  = "GCS_BUCKET"
        value = google_storage_bucket.media.name
      }
      # Setting this is what switches the sync from signing each recording
      # to handing out a plain URL. Absent, the API signs against GCS_BUCKET
      # exactly as before.
      #
      # Conditional because the bucket is created empty: switching over
      # before the recordings are copied in gives every word a URL that
      # 404s. See serve_word_audio_publicly in variables.tf for the order.
      dynamic "env" {
        for_each = var.serve_word_audio_publicly ? [1] : []
        content {
          name  = "GCS_WORDS_BUCKET"
          value = google_storage_bucket.words.name
        }
      }
      # Set explicitly although the service could discover it from the
      # metadata server, so that the same code path runs here and on a
      # developer's laptop. A fallback that only ever fires in production is
      # a fallback nobody has tested (SH-017).
      env {
        name  = "GCS_SIGNER_SERVICE_ACCOUNT"
        value = google_service_account.api.email
      }
      # The Cloud Tasks client refuses to construct unless all four of these
      # are set, and it is built per request -- so a missing one is not a
      # degraded queue, it is a 500 on every endpoint that sends mail, with
      # the service still passing its health checks. GOOGLE_CLOUD_PROJECT and
      # TASK_HANDLER_BASE_URL were missing from the first deploy and every
      # OTP request failed that way.
      env {
        name  = "TASK_QUEUE_BACKEND"
        value = "cloudtasks"
      }
      env {
        name  = "GOOGLE_CLOUD_PROJECT"
        value = var.project_id
      }
      env {
        name  = "CLOUD_TASKS_QUEUE"
        value = var.enable_runtime ? google_cloud_tasks_queue.default[0].name : ""
      }
      env {
        name  = "CLOUD_TASKS_LOCATION"
        value = var.region
      }

      # Both the callback URL and the OIDC audience -- see local.api_base_url
      # for why it is composed rather than read off the service. The audience
      # is what stops a token minted for some other service being replayed
      # here; empty, the handler skips that check entirely.
      env {
        name  = "TASK_HANDLER_BASE_URL"
        value = local.api_base_url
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
        name  = "SMTP_PORT"
        value = tostring(var.smtp_port)
      }

      # Where the links in that mail point. Without it the application falls
      # back to http://127.0.0.1:5173 and every password-reset mail sends the
      # recipient to their own machine -- which fails in the quietest way
      # available, since the mail arrives and looks correct.
      env {
        name  = "PORTAL_BASE_URL"
        value = var.portal_base_url != "" ? var.portal_base_url : "https://${local.hosting_site_id}.web.app"
      }
      env {
        name  = "SMTP_FROM"
        value = var.smtp_from
      }
      # The scorer (PT-020). "fake" until scorer is set; see variables.tf.
      env {
        name  = "SCORER"
        value = var.scorer
      }
      env {
        name  = "GEMINI_MODEL"
        value = var.gemini_model
      }
      env {
        name  = "VERTEX_LOCATION"
        value = var.vertex_location
      }
      env {
        name  = "GEMINI_PRICE_INPUT_PER_M"
        value = var.gemini_price_input_per_m
      }
      env {
        name  = "GEMINI_PRICE_OUTPUT_PER_M"
        value = var.gemini_price_output_per_m
      }
      env {
        name  = "CLOUD_TASKS_SERVICE_ACCOUNT"
        value = var.enable_runtime ? google_service_account.tasks[0].email : ""
      }

      # The application assembles its own DSN from these rather than being
      # handed a whole DATABASE_URL, so that the password stays a Secret
      # Manager reference below. A URL passed as a plain environment variable
      # would carry the password in the service definition, where anyone with
      # run.services.get could read it.
      dynamic "env" {
        for_each = var.enable_data ? [1] : []
        content {
          name  = "DB_CONNECTION_NAME"
          value = google_sql_database_instance.pg[0].connection_name
        }
      }
      dynamic "env" {
        for_each = var.enable_data ? [1] : []
        content {
          name  = "DB_NAME"
          value = google_sql_database.app[0].name
        }
      }
      dynamic "env" {
        for_each = var.enable_data ? [1] : []
        content {
          name  = "DB_USER"
          value = google_sql_user.app[0].name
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

      # Declaring the volume is not enough -- it has to be mounted, or the
      # socket never appears in the container and DB_CONNECTION_NAME points
      # at a path that does not exist. In the v1 API the Cloud SQL annotation
      # did both, which is why this is easy to leave out.
      dynamic "volume_mounts" {
        for_each = var.enable_data ? [1] : []
        content {
          name       = "cloudsql"
          mount_path = "/cloudsql"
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

# ------------------------------------------------------------- migrations

# Alembic, as a job rather than as something the service does on startup.
#
# Startup migration is the usual shortcut and it is wrong on Cloud Run: the
# platform starts instances concurrently, so N containers would race to take
# the same lock, and a failed migration would surface as a revision that will
# not go healthy rather than as a step that failed. As a job it runs once,
# finishes before traffic shifts, and its exit code stops the deploy.
#
# The image is the same one the service runs -- CI passes the identical digest
# to both -- so a migration can never be from a different build than the code
# that expects it.
resource "google_cloud_run_v2_job" "migrate" {
  count = var.enable_runtime && var.enable_data ? 1 : 0

  # Acting as the api account is checked on every update; see main.tf.
  depends_on = [google_service_account_iam_member.terraform_acts_as_api]

  project  = var.project_id
  name     = "${local.prefix}-migrate"
  location = var.region

  deletion_protection = false

  template {
    template {
      service_account = google_service_account.api.email

      # One attempt. A migration that failed will fail again the same way,
      # and a retry only widens the window in which half of it has been
      # applied. The deploy stops and a person looks.
      max_retries = 0
      timeout     = "900s"

      containers {
        image   = var.api_image
        command = ["alembic"]
        args    = ["upgrade", "head"]

        resources {
          limits = {
            cpu    = "1"
            memory = "512Mi"
          }
        }

        env {
          name  = "ENVIRONMENT"
          value = var.environment
        }
        env {
          name  = "DB_CONNECTION_NAME"
          value = google_sql_database_instance.pg[0].connection_name
        }
        env {
          name  = "DB_NAME"
          value = google_sql_database.app[0].name
        }
        env {
          name  = "DB_USER"
          value = google_sql_user.app[0].name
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
        # Not used by any migration, but Settings validates at import and
        # refuses to build without one. Better that than making the
        # application's own guard conditional on who is importing it.
        env {
          name = "SECRET_KEY"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.app["secret-key"].secret_id
              version = "latest"
            }
          }
        }

        volume_mounts {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }
      }

      volumes {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [google_sql_database_instance.pg[0].connection_name]
        }
      }
    }
  }

  lifecycle {
    # As with the service: Terraform owns the job, CI owns the image in it.
    ignore_changes = [
      template[0].template[0].containers[0].image,
      client,
      client_version,
    ]
  }
}

# Update the job's image and run it. roles/run.developer carries run.jobs.run
# and the executions permissions, scoped to this one job.
resource "google_cloud_run_v2_job_iam_member" "deploy_migrate" {
  count = var.enable_runtime && var.enable_data ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.migrate[0].name
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deploy.email}"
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

# There is deliberately no invoker grant for Firebase Hosting here.
#
# One used to name firebase-app-hosting-compute@, which was wrong twice over:
# that is the service agent for Firebase *App* Hosting, a different product,
# and Firebase Hosting's rewrite does not present an identity at all.
# Firebase's own setup guide tells you to answer yes to "allow unauthenticated
# invocations" for exactly this reason. Left as it was, every call the portal
# made through /api would have come back 403 on the first deploy.
#
# invoker_iam_disabled on the service above replaces it. The alternative --
# Hosting serving the SPA from one origin while the browser calls Cloud Run on
# another -- breaks the SameSite=Lax session cookie the portal depends on,
# which is the same reason vite.config.ts proxies /api in development. One
# origin is the design; a publicly invocable API is its price.

# The queue builds its OIDC tokens as this account, so it must be able to
# impersonate itself — the same pattern as signing GCS URLs without a key.
resource "google_service_account_iam_member" "tasks_self_impersonate" {
  count = var.enable_runtime ? 1 : 0

  service_account_id = google_service_account.tasks[0].name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_service_account.tasks[0].email}"
}

# The api service puts tasks on the queue, so it needs to be allowed to.
# Missing from the first deploy: the queue existed, the service knew its name,
# and every enqueue came back 403 cloudtasks.tasks.create.
resource "google_cloud_tasks_queue_iam_member" "api_enqueues" {
  count = var.enable_runtime ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = google_cloud_tasks_queue.default[0].name
  role     = "roles/cloudtasks.enqueuer"
  member   = "serviceAccount:${google_service_account.api.email}"
}

# Enqueuing is not enough on its own. Each task carries an OIDC token minted
# as the tasks account, and naming a service account in a task is "acting as"
# it, which Google gates separately -- so without this the enqueue fails a
# second time, on a different permission, after the one above is granted.
#
# This is narrow on purpose: serviceAccountUser is granted on that one account
# rather than at project level, so the api can act as the queue's caller and
# as nothing else.
resource "google_service_account_iam_member" "api_acts_as_tasks" {
  count = var.enable_runtime ? 1 : 0

  service_account_id = google_service_account.tasks[0].name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.api.email}"
}

output "api_url" {
  value = var.enable_runtime ? google_cloud_run_v2_service.api[0].uri : null
}

output "task_queue" {
  value = var.enable_runtime ? google_cloud_tasks_queue.default[0].id : null
}

# The names CI deploys to. Emitted rather than reconstructed in the workflow,
# so renaming an environment does not silently leave a deploy pointing at a
# service that no longer exists.
output "api_service" {
  value = var.enable_runtime ? google_cloud_run_v2_service.api[0].name : null
}

output "migrate_job" {
  value = var.enable_runtime && var.enable_data ? google_cloud_run_v2_job.migrate[0].name : null
}
