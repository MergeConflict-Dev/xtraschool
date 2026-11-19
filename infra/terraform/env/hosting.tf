# Stage 2 — Firebase Hosting for the Talent Portal (ADR 0008).
#
# This is what replaces the external HTTPS load balancer: it carries the custom
# domain and the managed certificate at no cost, saving $263/year, and it puts
# the SPA and the API on one origin so the session cookie stays first-party.
#
# The rewrite itself lives in firebase.json beside the portal source, not here.
# Terraform owns the site; the deploy owns its contents, the same division as
# Cloud Run and its image.

# Firebase resources are beta-only. The provider is configured in providers.tf
# and is unused unless enable_runtime is set.

resource "google_firebase_project" "this" {
  count    = var.enable_runtime ? 1 : 0
  provider = google-beta

  project = var.project_id
}

resource "google_firebase_hosting_site" "portal" {
  count    = var.enable_runtime ? 1 : 0
  provider = google-beta

  project = var.project_id
  site_id = local.hosting_site_id

  depends_on = [google_firebase_project.this]
}

# Firebase Hosting deploys are not Terraform's job — `firebase deploy` uploads
# the build. What Terraform grants is the ability to do it.
#
# This is the one grant here that cannot be scoped to a single resource:
# Firebase Hosting IAM is project-level, so a staging deploy identity could in
# principle publish to the production site. ADR 0006 bans project-level grants
# precisely to avoid this, and this is the documented exception. The mitigation
# is the GitHub side: production deploys only run in the `production` GitHub
# Environment, which only a v* tag may deploy to.
#
# Revisit if Google ships site-level IAM.
resource "google_project_iam_member" "deploy_hosting" {
  count = var.enable_runtime ? 1 : 0

  project = var.project_id
  role    = "roles/firebasehosting.admin"
  member  = "serviceAccount:${google_service_account.deploy.email}"
}

output "hosting_site" {
  value       = var.enable_runtime ? google_firebase_hosting_site.portal[0].site_id : null
  description = "Serves at <site>.web.app until a custom domain is attached."
}

output "hosting_url" {
  value = var.enable_runtime ? "https://${local.hosting_site_id}.web.app" : null
}
