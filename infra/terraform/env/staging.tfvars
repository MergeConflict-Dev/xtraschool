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
