# Terraform — ExtraSchool on Google Cloud

Everything in `asia-south1` (Mumbai), in a single project: **`xtraschool-513706`**
(number `866045239944`, billing account `01D683-B82138-919BDF`).

> **There is no staging environment any more.** It was destroyed in December
> 2026, when every change started going straight to production. Mentions of
> staging below are history. CI only formats and validates Terraform; the one
> environment, production, is applied by hand with `infra/scripts/tf.sh
> production plan|apply`, and the whole plan is read before every apply.

## The constraint this is built around

Spell Bee runs **once a year**, with light traffic when it runs and none at all
the rest of the time. An architecture that bills by the hour is the wrong shape
for that, however small the instances are. So the rule here is:

> Nothing bills by the hour unless it is doing work.

That is not a nice-to-have. It is the difference between roughly **$55/year**
and roughly **$420/year**, and it drove real architectural choices — see
ADR 0006 and ADR 0007.

| Period | What is running | $/month |
| --- | --- | --- |
| Development (now → ~week 10) | registry, secrets, buckets | **~1** |
| Event season (~3 months) | + Cloud SQL micro, Cloud Run | **~12** |
| Out of season (~9 months) | Cloud SQL **stopped**, storage only | **~3** |

In rupees, at Google's fixed billing rate of **Rs 95.230/USD** plus 18% India
GST: about **Rs 1,270/month** in production, or **Rs 60/month** during
development. Cloud SQL is 95% of that; everything else together is Rs 50.

Cloud Run scales to zero and stays inside its free tier at this volume. During
development the database is the local `docker-compose` stack, not a cloud one —
so there is nothing to pay for until staging deploys begin.

### What we deliberately do not run

| Not used | Would cost | Instead |
| --- | --- | --- |
| Memorystore for Valkey | **$23.36/mo** | Cloud Tasks (free tier), Postgres sessions, no cache |
| HTTPS load balancer | **$21.90/mo** idle | Firebase Hosting, which includes a custom domain and TLS |
| Cloud DNS | $0.20/mo | Firebase Hosting manages the domain |
| Cloud NAT | ~$32/mo | not needed — no VPC |
| Cloud SQL HA (Regional) | +$9.20/mo | Zonal, with backups and a tested restore |

Dropping Memorystore also removes the VPC, the Private Service Connect policy
and Direct VPC egress. Cloud Run reaches Cloud SQL over its native socket
integration. The cheapest design here is also the simplest one, which does not
usually happen.

### Mumbai prices, from the Cloud Billing Catalog API

Pulled with `infra/scripts/gcp_prices.py`, not estimated. Re-run it before
changing instance sizes.

| | $/hour | $/month |
| --- | --- | --- |
| Cloud SQL PostgreSQL, Zonal Micro (`db-f1-micro`) | 0.0126 | 9.20 |
| Cloud SQL PostgreSQL, Zonal `db-g1-small` | 0.0420 | 30.66 |
| Cloud SQL PostgreSQL, Regional (HA) Micro | 0.0252 | 18.40 |
| Cloud SQL "Developer Compute" | 0.1200 | 87.60 |
| Cloud SQL storage, SSD / HDD | — | 0.204 / 0.108 per GiB |
| Cloud SQL backups | — | 0.096 per GiB |
| Memorystore Valkey, `CUSTOM_PICO` | 0.0320 | 23.36 |
| HTTPS load balancer, first forwarding rule | 0.0300 | 21.90 |

Two of those are worth remembering. "Developer" edition is **ten times** the
price of micro, despite the name. And the load balancer bills $21.90/month
having served zero requests.

## Why three root configurations

| Root | Applied | Holds |
| --- | --- | --- |
| `bootstrap/` | once, by hand, **local state** | the GCS bucket every other config stores its state in |
| `platform/` | once | things that exist regardless of environment: enabled APIs, Artifact Registry, the GitHub identity federation, the budget |
| `env/` | once per environment | service accounts, buckets, secrets, database, Cloud Run services |

`bootstrap` keeps local state because it creates the bucket that would hold its
own state.

`platform` is separate from `env` because **staging and production share one GCP
project**. With a single root, `terraform destroy` on staging would take the
GitHub trust and the image registry with it. Separating them means a staging
mistake cannot reach production's foundations. See ADR 0006.

## Apply order

Terraform is not installed locally — `infra/scripts/tf.sh` runs it through
Docker with your gcloud credentials mounted read-only, and supplies the right
backend config and `-var-file` for each layer so they cannot be mixed up:

```bash
infra/scripts/tf.sh bootstrap  apply   # once, ever — the state bucket
infra/scripts/tf.sh platform   apply   # APIs, registry, GitHub trust, budget
infra/scripts/tf.sh staging    apply   # stage 1 for staging
infra/scripts/tf.sh production plan    # not applied until week 12
```

Set the quota project once first, or the budget API refuses the call:

```bash
gcloud auth application-default set-quota-project xtraschool-513706
```

Terraform is not installed locally. Run it through Docker instead — same
version as CI, nothing added to your machine:

```bash
docker run --rm -it -v "$PWD:/wd" -w /wd \
  -v "$HOME/.config/gcloud:/root/.config/gcloud" \
  hashicorp/terraform:1.17 init
```

## Stages

Stage 2 and 3 are written but switched off. Turning one on is a flag, not a
scramble.

| Stage | Flag | When |
| --- | --- | --- |
| 1 | *(always)* | APIs, registry, WIF, service accounts, buckets, secrets, budget |
| 2 | `enable_data`, `enable_runtime` | **on for staging** since `SH-023`; still off for production |
| 3 | *(none needed)* | release, week 12–14 — production `env/` apply, no new services |

There is no `enable_edge`. The load balancer, Cloud Armor and Cloud DNS that
stage 3 once contained were deleted when the portal moved to Firebase Hosting
(ADR 0008), which provides the custom domain and TLS at no cost.

## Switching word audio to the public bucket

A one-time migration, and the only deliberately public bucket in the
project. Do it in this order; the middle step is the one that matters.

The recordings are synthetic speech of dictionary words, identical on every
laptop. Answer sheets stay in the media bucket, which keeps
`public_access_prevention = "enforced"` and is untouched by any of this.

Why at all: each presigned URL costs a round trip to IAM — there is no
private key to sign with locally (ADR 0004) — so a full 12,485-word sync
spent about twenty minutes signing before a laptop had downloaded anything,
and the pages had to be cut to fifty words to stay inside the client's
timeout. A public object needs no signature.

```bash
# 1. Create the bucket. serve_word_audio_publicly defaults to false, so the
#    API carries on signing and nothing changes yet.
infra/scripts/tf.sh production apply

# 2. Copy the recordings in. The bucket is EMPTY until this finishes, and an
#    API pointed at an empty bucket gives every word a URL that 404s.
gcloud storage rsync -r gs://xtraschool-513706-production-media/words gs://xtraschool-513706-production-words/words

# 3. Check the counts match before switching anything over.
# expect 12485, the same number the media bucket holds
gcloud storage ls --recursive "gs://xtraschool-513706-production-words/words/**" | grep -c "[.]mp3$"

# 4. Flip it: set serve_word_audio_publicly = true in production.tfvars,
#    then apply. This sets GCS_WORDS_BUCKET on the API and is what actually
#    changes behaviour.
infra/scripts/tf.sh production apply
```

Rollback is step 4 in reverse — set it back to `false` and apply. The API
returns to signing against the media bucket, where the originals still are;
nothing is deleted from there by any of the above.

## Switching on Gemini (the real scorer)

The API's service account already holds `roles/aiplatform.user`
(`api_vertex_user` in env/data.tf), and the Vertex AI API is enabled by the
platform config. There is no API key: the API calls Gemini as itself. What
stays off until someone decides is the scorer itself -- `scorer` defaults to
`"fake"`, because staging applies from CI and switching on a paid model
should not be a side effect of a merge.

1. Pick the model in the console: Vertex AI → Model Garden, a current Gemini
   Flash model available in the region you choose. Copy its exact id.
2. Look up its prices on the Vertex AI pricing page: input and output, per
   million tokens (output includes thinking).
3. In the environment's tfvars:

   ```hcl
   scorer                    = "gemini"
   gemini_model              = "<exact model id>"
   vertex_location           = "asia-south1"   # or "global" if the model is only there
   gemini_price_input_per_m  = "<input $ per 1M tokens>"
   gemini_price_output_per_m = "<output $ per 1M tokens>"
   ```

4. Apply. The API refuses to start if `scorer` is gemini and `gemini_model`
   is empty, so a typo fails the deploy rather than every sheet.
5. Mark one small batch (100) and compare its quote with what it spent:
   from then on quotes use the measured cost per page of the last 200
   marks, not the estimate.

Rollback is `scorer = "fake"` and apply. Marks already made stay, labelled
with the model that made them.

## Stopping the database out of season

This is the single biggest lever on the annual bill, and it is one command:

```bash
# stop: ~$11/mo -> ~$2/mo. Both flags, not just the first — see below.
gcloud sql instances patch es-production-pg --activation-policy NEVER \
  --no-assign-ip --project=xtraschool-513706

# start, a few weeks before the event
gcloud sql instances patch es-production-pg --activation-policy ALWAYS \
  --assign-ip --project=xtraschool-513706
```

**`--no-assign-ip` is not optional.** A public IPv4 bills roughly
**$0.01/hour while the instance is stopped** — about $7/month, which is more
than the stopped instance itself and would quietly undo most of this saving.
The address has to exist at all because the Cloud SQL connector dials the
instance over it; private IP would need the VPC that ADR 0007 removed.

Restarting hands back a *different* address, and that costs nothing here:
Cloud Run connects by instance connection name, never by address. Both
settings are in `ignore_changes`, so neither reads as drift.

A stopped instance keeps its data and its storage bill, refuses connections, and
stays stopped until started — it is not restarted automatically. Any maintenance
update it missed is applied on the next start.

Do not let Terraform fight this. `activation_policy` is in `ignore_changes` on
the instance, so stopping it by hand does not show up as drift that the next
`apply` reverses.

## No service-account keys

GitHub Actions authenticates through Workload Identity Federation. No JSON key
is created, stored as a repo secret, or rotated. The trust is pinned to this one
repository, and each environment's deploy identity is restricted further —
staging to `refs/heads/main`, production to the `production` GitHub environment,
which only `v*` tags may deploy to.

If you ever find yourself about to run `gcloud iam service-accounts keys create`,
something has gone wrong. Ask instead why the workload cannot federate.

## The API is invocable without credentials, on purpose

Firebase Hosting's rewrite reaches Cloud Run as an **anonymous caller**. It
presents no identity and there is no way to make it present one — Firebase's
own setup guide says to allow unauthenticated invocations for exactly this
case. So `enable_runtime` sets `invoker_iam_disabled = true` on the service.

Two things follow, and neither is obvious from the resource:

- **This is not `allUsers`.** It has the same effect, but the project sits
  under an organization whose `iam.allowedPolicyMemberDomains` policy permits
  a single customer id, so an `allUsers` IAM binding is refused outright.
  Disabling the invoker check is the only route that works here.
- **The application is the security boundary**, not the platform. Every route
  requires a session, and the login throttles are in `settings.py` rather than
  at the edge, because ADR 0008 dropped the load balancer and took Cloud Armor
  with it. If that ever stops being enough, the answer is a load balancer in
  front at $21.90/month, not an IAM change.

The alternative — Hosting serving the SPA on one origin while the browser
calls Cloud Run on another — breaks the `SameSite=Lax` session cookie, which
is the same reason `vite.config.ts` proxies `/api` in development.

## Secrets

Terraform creates **empty secret containers**. It never holds a value. Add them
by hand, once:

```bash
printf '%s' "$VALUE" | gcloud secrets versions add es-staging-smtp-password \
  --data-file=- --project=xtraschool-513706
```

The exception is the database password, which Terraform generates and writes to
Secret Manager so nobody ever handles it. That value does land in Terraform
state — which is why the state bucket has uniform access, public access
prevention and versioning, and why nobody downloads it.

## Alerts and error reporting (SH-005)

**Alerts** live in `env/monitoring.tf`: one when sign-in email fails (OTP
codes, password resets) and one when the api answers more than four 5xx in
five minutes. Both email `alert_emails`, the project mailbox by default.
They are behind `enable_alerts`, off until the Terraform service account
can create them:

1. Apply `platform/` by hand. It now grants that account
   `roles/monitoring.alertPolicyEditor` and `roles/logging.configWriter`.
2. Set `enable_alerts = true` in `staging.tfvars` and push. CI applies it.

The email channel sends a verification message the first time; somebody
with the mailbox has to click it, or nothing arrives.

**Sentry** is off everywhere until it has an address, and turning it on is a
decision about children's data leaving India (see the README), not only a
configuration step. Each app has its own switch:

| App | Switch | Where |
| --- | --- | --- |
| api | `es-<env>-sentry-dsn` | Secret Manager, as above. Picked up by the next revision. |
| portal | `PORTAL_SENTRY_DSN` | GitHub environment *variable* (not a secret: it is in the page). Also add the DSN's ingest host, by its full name, to `connect-src` in `apps/web/firebase.json` for both sites; the deploy refuses to build otherwise. |
| examiner | `EXAMINER_SENTRY_DSN` | Read at runtime on the examiner's machine; whether the installer carries one is EX-013's decision. |

What each sends is in `apps/api/src/extraschool_api/api/error_reporting.py`
and `apps/web/src/errorReporting.ts`: errors with their stack, the path and
the request id, and nothing that names a person.

## First administrator

A new environment has no accounts, and every other account is made by an
administrator from the Users screen. `infra/scripts/first_admin.py` makes that
first one: no password, `must_change_password` set, refused if any
administrator already exists. The person then sets their own password through
**Forgot password** on the portal, so nobody else ever knows it.

It needs the database, which only the Cloud SQL connector can reach. Run the
[Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/sql-proxy)
in one terminal (`gcloud components install cloud-sql-proxy` once):

```bash
cloud-sql-proxy --port 5433 xtraschool-513706:asia-south1:es-production-pg
```

and in another, from the repo root -- the password goes from Secret Manager
into the variable without being printed:

```bash
DB_PASSWORD="$(gcloud secrets versions access latest \
  --secret=es-production-db-password --project=xtraschool-513706)"
DATABASE_URL="postgresql://extraschool:${DB_PASSWORD}@127.0.0.1:5433/extraschool" \
  uv run --project apps/api python infra/scripts/first_admin.py \
  --email you@example.com --name "Your Name"
unset DB_PASSWORD
```

Two statements, not one: in `A=x B="$A" cmd`, `$A` is expanded before
either assignment happens, and the URL would carry an empty password.

The deploy has to have run first: the script needs the tables the migrations
create.
