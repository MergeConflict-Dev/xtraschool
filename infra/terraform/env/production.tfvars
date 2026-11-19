environment = "production"

# Stage 2 for production, turned on for the first production release of the
# examiner app: an installer on the `latest` channel refuses to build until
# the production API answers (release.yml), so the portal has to exist first.
#
# This apply starts the meter: Cloud SQL is about Rs 1,270/month while it
# runs. Out of season, stop the instance rather than destroying it -- see
# "Stopping the database out of season" in ../README.md.
enable_data    = true
enable_runtime = true

db_availability_type      = "ZONAL"
db_point_in_time_recovery = true

# Same Workspace mailbox as staging (SH-024). The password is NOT here; it is
# a Google App Password added by hand to es-production-smtp-password:
#
#   printf '%s' "<app password>" | gcloud secrets versions add \
#     es-production-smtp-password --data-file=- --project=xtraschool-513706
#
# smtp_from matches smtp_user because Gmail rejects a From header that is
# neither the authenticated user nor a verified alias.
smtp_host = "smtp.gmail.com"
smtp_user = "hello@mergeconflict.in"
smtp_from = "ExtraSchool <hello@mergeconflict.in>"

# The portal's own addresses, the only pages that upload scanned sheets
# straight to the media bucket (PT-012). Left empty until now, which meant
# the bucket refused every browser upload before a byte was sent. Both
# Firebase spellings: a browser treats them as different origins.
cors_origins = [
  "https://xtraschool-513706-production.web.app",
  "https://xtraschool-513706-production.firebaseapp.com",
]
