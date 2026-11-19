environment = "staging"

# Stage 2, turned on by SH-023. This is the apply that starts the meter:
# Cloud SQL db-f1-micro is about $10.76/month and is roughly 95% of the whole
# bill. Cloud Run, Cloud Tasks and Firebase Hosting scale to zero and stay
# inside their free tiers at this volume.
#
# Out of season, stop the instance rather than destroying it -- see "Stopping
# the database out of season" in ../README.md.
enable_data    = true
enable_runtime = true

# Mail goes out through the company Workspace mailbox (SH-024). Setting
# smtp_host is what flips SMTP_BACKEND from "sink" to "smtp": until it was
# set, every OTP was accepted and written to a container filesystem nobody
# reads, with no error anywhere.
#
# The password is NOT here and never will be. It is a 16-character Google App
# Password held in Secret Manager as es-staging-smtp-password, added by hand:
#
#   printf '%s' "<app password>" | gcloud secrets versions add \
#     es-staging-smtp-password --data-file=- --project=xtraschool-513706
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
  "https://xtraschool-513706-staging.web.app",
  "https://xtraschool-513706-staging.firebaseapp.com",
]
