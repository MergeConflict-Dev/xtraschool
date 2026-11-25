# Stage 2 — Cloud SQL. Off by default; see variables.tf.
#
# This is ~95% of the running cost, so it stays absent until something needs
# it. Cloud Run reaches it over the native Cloud SQL socket integration, so
# there is no VPC, no private IP and no Direct VPC egress (ADR 0007).

resource "google_sql_database_instance" "pg" {
  count = var.enable_data ? 1 : 0

  project          = var.project_id
  name             = "${local.prefix}-pg"
  region           = var.region
  database_version = "POSTGRES_16"

  # Production is protected twice: Terraform refuses to plan a destroy, and
  # the API refuses to perform one.
  deletion_protection = var.environment == "production"

  settings {
    tier              = var.db_tier
    edition           = "ENTERPRISE" # shared-core tiers do not exist in Enterprise Plus
    availability_type = var.db_availability_type
    disk_type         = var.db_disk_type
    disk_size         = var.db_disk_size_gb

    # Autoresize is on so a full disk never takes the service down mid-event,
    # but capped — an unbounded disk is an unbounded bill, and storage keeps
    # billing after it grows even if the data is later deleted.
    disk_autoresize       = true
    disk_autoresize_limit = 50

    backup_configuration {
      enabled                        = true
      start_time                     = "19:30" # 01:00 IST — every user is in India
      point_in_time_recovery_enabled = var.db_point_in_time_recovery
      backup_retention_settings {
        retained_backups = 7
        retention_unit   = "COUNT"
      }
    }

    maintenance_window {
      day          = 7  # Sunday
      hour         = 20 # 01:30 IST Monday
      update_track = "stable"
    }

    ip_configuration {
      # A public IP, which this block used to refuse and Cloud SQL refuses to
      # exist without:
      #
      #   Error 400: At least one of Public IP or Private IP or PSC
      #   connectivity must be enabled.
      #
      # The premise it was written on -- that the Cloud SQL socket needs no
      # address -- had it the wrong way round. /cloudsql is a Unix socket
      # *inside the container*; behind it the connector dials the instance,
      # and with no VPC in the picture it dials the public IP. Private IP is
      # the alternative, and it requires Direct VPC egress or a Serverless
      # VPC Access connector -- the VPC that ADR 0007 removed to save ~$32 a
      # month.
      #
      # An address is not an open door. `authorized_networks` is deliberately
      # absent, so no network may open a TCP connection to this instance at
      # all: the only route in is the Cloud SQL connector, which proves who
      # it is with IAM and is encrypted by ssl_mode below. Adding a
      # 0.0.0.0/0 entry here is the change that would make this dangerous,
      # and nothing needs one -- local development runs against
      # docker-compose, not this instance.
      ipv4_enabled = true

      ssl_mode = "ENCRYPTED_ONLY"
    }

    insights_config {
      query_insights_enabled = true
      query_string_length    = 1024
    }

    user_labels = {
      environment = var.environment
      managed_by  = "terraform"
    }
  }

  lifecycle {
    # Stopping the instance out of season is a deliberate manual act and the
    # single biggest lever on the annual bill — roughly 9,300 INR a year. It
    # must not read as drift that the next apply quietly reverses.
    #
    #   gcloud sql instances patch es-production-pg --activation-policy NEVER
    #
    # ipv4_enabled is here for the same reason and is part of the same act: a
    # public IPv4 bills about $0.01/hour *while the instance is stopped*, so
    # leaving it on out of season would cost more than the stopped instance
    # does. Releasing it hands back a different address on the next start,
    # which costs nothing here — the connector dials the instance by its
    # connection name and never by address.
    ignore_changes = [
      settings[0].activation_policy,
      settings[0].ip_configuration[0].ipv4_enabled,
    ]
  }
}

resource "google_sql_database" "app" {
  count = var.enable_data ? 1 : 0

  project  = var.project_id
  instance = google_sql_database_instance.pg[0].name
  name     = "extraschool"

  # Matches infra/postgres/init/01-databases.sql locally, so a dump moves
  # between the two without surprises.
  charset   = "UTF8"
  collation = "en_US.UTF8"
}

resource "google_sql_user" "app" {
  count = var.enable_data ? 1 : 0

  project  = var.project_id
  instance = google_sql_database_instance.pg[0].name
  name     = "extraschool"
  password = random_password.db.result
}

# Lets the Cloud Run runtime open the socket. Project-scoped because that is
# the only scope Cloud SQL offers for this role; it grants the ability to
# connect, not to read any particular database.
resource "google_project_iam_member" "api_cloudsql_client" {
  count = var.enable_data ? 1 : 0

  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.api.email}"
}

# Lets the API call Gemini on Vertex AI as itself (PT-020) -- the reason
# the scorer needs no API key. Granted whether or not the real scorer is
# switched on: on its own it spends nothing, and granting it ahead means
# switching on is one variable rather than an IAM change on the same day.
resource "google_project_iam_member" "api_vertex_user" {
  project = var.project_id
  role    = "roles/aiplatform.user"
  member  = "serviceAccount:${google_service_account.api.email}"
}

output "db_connection_name" {
  value       = var.enable_data ? google_sql_database_instance.pg[0].connection_name : null
  description = "project:region:instance — the Cloud Run socket annotation."
}
