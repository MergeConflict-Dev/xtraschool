variable "project_id" {
  type    = string
  default = "xtraschool-513706"
}

variable "region" {
  type    = string
  default = "asia-south1"
}

variable "state_bucket" {
  type        = string
  default     = "xtraschool-513706-tfstate"
  description = "Created by bootstrap/. Also where platform/ keeps the state this config reads."
}

variable "environment" {
  type        = string
  description = "staging or production. Prefixes every resource name."

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production — the name prefixes and IAM conditions assume it."
  }
}

variable "cors_origins" {
  type        = list(string)
  default     = []
  description = "Origins allowed to PUT answer sheets straight to GCS. Empty until the portal has a URL."
}

# ------------------------------------------------------- staged provisioning
#
# Spell Bee runs once a year, so nothing is created before it is needed
# (ADR 0007). Stage 1 — identities, buckets, secrets — is always on and costs
# about $0.50/month. These flags switch on the parts that bill by the hour.

variable "enable_data" {
  type        = bool
  default     = false
  description = <<-EOT
    Cloud SQL. About $10.76/month once on, which is roughly 95% of the entire
    bill. Turn on at SH-023, when staging first needs a real database;
    development runs against the local docker-compose stack until then.
  EOT
}

variable "enable_runtime" {
  type        = bool
  default     = false
  description = "Cloud Run services and the Cloud Tasks queue. Scales to zero, so effectively free."
}

# ----------------------------------------------------------------- database

variable "db_tier" {
  type        = string
  default     = "db-f1-micro"
  description = <<-EOT
    db-f1-micro is $0.0126/hour in Mumbai — the cheapest Cloud SQL there is,
    and a tenth of what the confusingly-named "Developer" edition costs. It is
    shared-core and therefore carries no SLA, which is acceptable for an event
    that is scheduled months ahead. Check prices before changing:
    python infra/scripts/gcp_prices.py
  EOT
}

variable "db_disk_size_gb" {
  type        = number
  default     = 10
  description = "10 GiB is the Cloud SQL minimum; it bills even while the instance is stopped."
}

variable "db_disk_type" {
  type        = string
  default     = "PD_HDD"
  description = "PD_HDD is $0.108/GiB vs $0.204 for SSD. At this volume the saving outweighs the IOPS."
}

variable "db_availability_type" {
  type        = string
  default     = "ZONAL"
  description = "REGIONAL doubles the compute cost for automatic failover. Revisit if the event grows."
}

variable "db_point_in_time_recovery" {
  type        = bool
  default     = false
  description = "PITR bills for write-ahead logs. Nightly backups are enough outside the event window."
}

# ------------------------------------------------------------------ runtime

variable "api_image" {
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
  description = <<-EOT
    Placeholder only. A Cloud Run service cannot be created without an image,
    and ours does not exist until SH-023 adds the Dockerfile. CI owns the image
    from the first deploy onward, which is why it sits in ignore_changes.
  EOT
}

variable "max_instances" {
  type        = number
  default     = 5
  description = <<-EOT
    A ceiling on the bill, not a capacity target. A retry storm or a crawler
    cannot scale this past five containers; a few dozen staff do not need more.
  EOT
}

variable "hosting_site_id" {
  type        = string
  default     = ""
  description = <<-EOT
    Firebase Hosting site, which becomes <site>.web.app and so must be globally
    unique. Empty means "<project>-<environment>". Change it if the apply comes
    back saying the name is taken.
  EOT
}

# ------------------------------------------------------------- email (SH-024)
#
# The password is a Secret Manager container (see local.secret_names); these
# three are configuration rather than secrets and are set per environment.
#
# They have to be set for mail to be sent at all: with SMTP_HOST empty the
# application refuses to build the SMTP adapter, and with SMTP_BACKEND left at
# its default it writes .eml files into a container filesystem nobody reads --
# which is the failure this product can least afford, because the symptom is
# an examiner who cannot sign in and no error anywhere.

variable "smtp_host" {
  type        = string
  description = "SMTP host. Port is 587 (STARTTLS); Cloud Run blocks outbound 25."
  default     = ""
}

variable "smtp_user" {
  type        = string
  description = "SMTP username. The app password itself is in Secret Manager."
  default     = ""
}

variable "smtp_from" {
  type        = string
  description = "The From header on every message."
  default     = "ExtraSchool <no-reply@extraschool.example>"
}

variable "smtp_port" {
  type        = number
  default     = 587
  description = <<-EOT
    587 for STARTTLS, 465 for implicit TLS. Never 25 -- Cloud Run blocks
    outbound 25 entirely, and the application refuses that value rather than
    letting every send hang until it times out.
  EOT
}

variable "portal_base_url" {
  type        = string
  default     = ""
  description = <<-EOT
    Where the links in outgoing mail point. Empty means the environment's
    Firebase Hosting site, which is right until a custom domain is attached.

    This has to be configuration rather than something derived from the
    request: a password-reset link built from the Host header points wherever
    an attacker says it does. Left unset entirely, the application default is
    http://127.0.0.1:5173 and every reset mail from a deployed environment
    sends people to their own laptop.
  EOT
}

variable "serve_word_audio_publicly" {
  type        = bool
  default     = false
  description = <<-EOT
    Whether the API hands out public URLs for word recordings instead of
    signing one per word.

    Off by default, and deliberately a second step. The bucket is created
    either way, but it is created empty, and an API pointed at an empty
    bucket answers every recording with a 404 -- a word list that syncs
    "successfully" and is silent. Staging applies from CI without anybody
    watching, so the default has to be the safe one.

    The order is: apply (bucket appears), copy the recordings into it, then
    set this true and apply again. Flipping it back is a safe rollback at
    any point -- the API returns to signing against the media bucket, where
    the originals still are.
  EOT
}

variable "scorer" {
  type        = string
  default     = "fake"
  description = <<-EOT
    Which scorer marks the sheets: "fake" (made-up, repeatable, free) or
    "gemini" (Gemini on Vertex AI, billed to this project).

    Off by default for the same reason as serve_word_audio_publicly: staging
    applies from CI, and turning on a paid model is a decision, not a side
    effect of a merge. Set gemini_model and the two prices with it.
  EOT
  validation {
    condition     = contains(["fake", "gemini"], var.scorer)
    error_message = "scorer is \"fake\" or \"gemini\"."
  }
}

variable "gemini_model" {
  type        = string
  default     = ""
  description = <<-EOT
    The exact Gemini model id, from the Vertex AI model list (Model Garden),
    e.g. a current Flash model. Required when scorer is "gemini"; the API
    refuses to start without it, so a typo fails the deploy, not the marking.
  EOT
}

variable "vertex_location" {
  type        = string
  default     = "asia-south1"
  description = "The Vertex AI region the model is called in, or \"global\"."
}

variable "gemini_price_input_per_m" {
  type        = string
  default     = "0"
  description = "US dollars per million input tokens for gemini_model, from the Vertex AI price sheet."
}

variable "gemini_price_output_per_m" {
  type        = string
  default     = "0"
  description = "US dollars per million output tokens (thinking included) for gemini_model."
}

# ------------------------------------------------------------- alerts (SH-005)

variable "enable_alerts" {
  type        = bool
  default     = false
  description = <<-EOT
    The log-based metric and alert policies in monitoring.tf. A separate
    switch because the Terraform service account cannot create them until
    the platform stack has granted it roles/monitoring.alertPolicyEditor and
    roles/logging.configWriter -- and the platform stack is applied by hand,
    not by CI. Turning this on first would fail every staging apply with a
    403. Apply infra/terraform/platform, then set this.
  EOT
}

variable "alert_emails" {
  type        = list(string)
  default     = ["hello@mergeconflict.in"]
  description = <<-EOT
    Who hears about a failing sign-in email or a burst of server errors. The
    project mailbox, for the same reason the budget alert uses it: an alert
    that reaches one person's inbox stops working the day they change jobs.
  EOT
}

variable "alert_5xx_per_5m" {
  type        = number
  default     = 4
  description = "Server errors from the api in five minutes above which someone is told."
}
