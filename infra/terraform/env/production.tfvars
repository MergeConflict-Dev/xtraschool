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
smtp_user = "hello@mergeconflict.co.in"
smtp_from = "ExtraSchool <hello@mergeconflict.co.in>"

# The portal's own addresses, the only pages that upload scanned sheets
# straight to the media bucket (PT-012). Left empty until now, which meant
# the bucket refused every browser upload before a byte was sent. Both
# Firebase spellings: a browser treats them as different origins.
cors_origins = [
  "https://xtraschool-513706-production.web.app",
  "https://xtraschool-513706-production.firebaseapp.com",
]

# Word recordings are served from the public bucket, not signed.
#
# Turned on only after the 12,485 recordings were copied into
# xtraschool-513706-production-words and counted against the media bucket
# they came from. The order matters: the bucket is created empty, and
# switching the API over before it is filled gives every word a URL that
# 404s -- a sync that reports success and leaves a silent word list.
#
# What this buys: each presigned URL cost a round trip to IAM (no private
# key, ADR 0004), so a full list spent about nineteen minutes signing and
# had to be paged fifty words at a time to stay inside the laptop's
# timeout. Unsigned, a page of five hundred costs what a page of none
# costs, and a full sync is 25 requests rather than 250.
#
# Setting this back to false is a complete rollback: the API returns to
# signing against the media bucket, where every original still is.
serve_word_audio_publicly = true

# The real scorer (PT-020), the same as staging: Gemini 3.5 Flash on Vertex
# AI in Mumbai, called as the API's service account -- no key. asia-south1
# keeps children's sheets, with their names and schools, processed in India.
# Prices are Google's regional list prices (Cloud Billing catalog, 28 Nov
# 2026), per million tokens; output includes thinking. Quotes use them until
# the first marks, then the measured cost per page.
#
# Without these the API marks with the stand-in scorer: made-up marks at no
# cost. This is the switch that starts the Vertex AI bill for Drawing.
scorer                    = "gemini"
gemini_model              = "gemini-3.5-flash"
vertex_location           = "asia-south1"
gemini_price_input_per_m  = "1.65"
gemini_price_output_per_m = "9.90"
