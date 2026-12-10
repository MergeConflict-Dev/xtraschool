# Alerts (SH-005). Off until enable_alerts is set -- see the variable for why
# it is a separate switch, and what has to happen first.
#
# Two things page a person, both chosen because they are how this product
# fails without anybody noticing:
#
#   - sign-in mail failing. An examiner whose code never arrives sees the same
#     screen as one whose account does not work, and the first anyone hears
#     of it is a phone call.
#   - the api answering 5xx. Every unhandled error is one, and so is a Cloud
#     Task that fails and is about to be retried.
#
# Both go to the project mailbox (var.alert_emails). The details of each
# error are in Cloud Logging under its request id, and in Sentry when that is
# on; the alert only has to say "look now".

locals {
  alerts   = var.enable_runtime && var.enable_alerts
  api_name = "${local.prefix}-api"
}

resource "google_monitoring_notification_channel" "alerts" {
  for_each = local.alerts ? toset(var.alert_emails) : toset([])

  project      = var.project_id
  display_name = "${local.prefix} alerts — ${each.value}"
  type         = "email"
  labels = {
    email_address = each.value
  }
}

# ------------------------------------------------------- sign-in email

# Counts the two events mail_queue.send_email logs when a message cannot go:
# the mail host refusing it (retried by Cloud Tasks, so one outage can count
# several times) and a template that cannot be rendered (not retried). The
# names are pinned by apps/api/tests/test_error_reporting.py; rename one in
# the code and that test fails rather than this alert going quiet.
resource "google_logging_metric" "email_failed" {
  count = local.alerts ? 1 : 0

  project     = var.project_id
  name        = "${local.prefix}-email-failed"
  description = "Emails the api could not send (OTP codes, password resets), by template."
  filter      = <<-EOT
    resource.type="cloud_run_revision"
    resource.labels.service_name="${local.api_name}"
    jsonPayload.event=("email_send_failed" OR "email_template_failed")
  EOT

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
    labels {
      key        = "template"
      value_type = "STRING"
    }
  }
  label_extractors = {
    template = "EXTRACT(jsonPayload.template)"
  }
}

resource "google_monitoring_alert_policy" "email_failed" {
  count = local.alerts ? 1 : 0

  project      = var.project_id
  display_name = "${local.prefix}: sign-in email is failing"
  combiner     = "OR"

  conditions {
    display_name = "An OTP or password-reset email could not be sent"
    condition_threshold {
      filter = join(" AND ", [
        "resource.type = \"cloud_run_revision\"",
        "metric.type = \"logging.googleapis.com/user/${google_logging_metric.email_failed[0].name}\"",
      ])
      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = ["metric.label.template"]
      }
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"
      trigger {
        count = 1
      }
    }
  }

  alert_strategy {
    auto_close = "1800s"
  }

  notification_channels = [for c in google_monitoring_notification_channel.alerts : c.id]

  documentation {
    mime_type = "text/markdown"
    content   = <<-EOT
      The api could not send an email in ${var.environment}. If the template is
      `examiner_otp`, examiners cannot sign in to the Spell Bee app.

      **Find it.** Cloud Logging, filter
      `jsonPayload.event="email_send_failed"` on `${local.api_name}`; the
      `error` field is the exception type, and the email log in the database
      has the full message.

      **Usual causes.** The SMTP App Password was revoked or rotated
      (Secret Manager `${local.prefix}-smtp-password`); Gmail's daily sending
      limit; the mail host down. Failed sends are retried by Cloud Tasks, so
      one outage can raise this several times.
    EOT
  }
}

# ------------------------------------------------------------ 5xx rate

# A count rather than a ratio: at this volume (a few hundred requests on a
# busy day) five server errors in five minutes is a fault whatever the
# traffic, and a ratio over a quiet night alerts on a single request.
resource "google_monitoring_alert_policy" "api_5xx" {
  count = local.alerts ? 1 : 0

  project      = var.project_id
  display_name = "${local.prefix}: api is answering 5xx"
  combiner     = "OR"

  conditions {
    display_name = "More than ${var.alert_5xx_per_5m} server errors in 5 minutes"
    condition_threshold {
      filter = join(" AND ", [
        "resource.type = \"cloud_run_revision\"",
        "resource.labels.service_name = \"${local.api_name}\"",
        "metric.type = \"run.googleapis.com/request_count\"",
        "metric.labels.response_code_class = \"5xx\"",
      ])
      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_DELTA"
        cross_series_reducer = "REDUCE_SUM"
      }
      comparison      = "COMPARISON_GT"
      threshold_value = var.alert_5xx_per_5m
      duration        = "0s"
      trigger {
        count = 1
      }
    }
  }

  alert_strategy {
    auto_close = "1800s"
  }

  notification_channels = [for c in google_monitoring_notification_channel.alerts : c.id]

  documentation {
    mime_type = "text/markdown"
    content   = <<-EOT
      `${local.api_name}` answered more than ${var.alert_5xx_per_5m} requests with a
      server error in five minutes.

      **Find it.** Cloud Logging, filter `jsonPayload.event="request_failed"`
      on `${local.api_name}`: each has its traceback and request id. A user
      who saw the error page can quote the same request id. Sentry has the
      same errors grouped, when it is on.

      **Usual causes.** A deploy (check the last one in GitHub Actions); the
      database stopped or out of connections; a Cloud Task failing over and
      over -- its path starts `/_tasks/`.
    EOT
  }
}
