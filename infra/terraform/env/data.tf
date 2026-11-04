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
      # No public IP. Cloud Run connects over the Cloud SQL socket, which does
      # not need one, and nothing else should be reaching this database.
      ipv4_enabled = false

      # Without a VPC there is no private network to attach to either; the
      # socket path is the only route in. Local development uses
      # docker-compose, not this instance.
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
    ignore_changes = [settings[0].activation_policy]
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

output "db_connection_name" {
  value       = var.enable_data ? google_sql_database_instance.pg[0].connection_name : null
  description = "project:region:instance — the Cloud Run socket annotation."
}
