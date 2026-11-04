# 8. Serve the portal from Firebase Hosting, rewriting /api to Cloud Run

Date: 2026-11-04
Status: Accepted

## Context

The Talent Portal is a static Vite build. The original plan ran it as a second
Cloud Run service behind an external HTTPS load balancer, which is the
conventional answer and costs **$21.90/month in Mumbai — $263 a year — before
serving a single request**. For a competition that runs once a year that is the
largest avoidable line in the budget after the database.

There is also a correctness problem hiding behind the cost one.
`docs/DEVELOPMENT.md` §3.3 specifies server-side **session cookies**. If the SPA
is served from one origin and the API from another — say `*.web.app` and
`*.run.app`, which are different registrable domains — the session cookie is a
**third-party cookie**. It would need `SameSite=None; Secure`, and browsers are
actively restricting exactly that. Building the authentication flow on it means
building on something being taken away.

Firebase Hosting can rewrite a path prefix to a Cloud Run service. Confirmed
against Google's documentation: **`asia-south1` is in the supported region
list.** A web search claimed otherwise; the documentation is authoritative and
the search was wrong.

## Decision

The portal is deployed to **Firebase Hosting**, in the same GCP project, with
`/api/**` rewritten to the Cloud Run `api` service in `asia-south1` and
everything else falling through to `index.html` for client-side routing.

```json
"rewrites": [
  { "source": "/api/**", "run": { "serviceId": "es-prod-api", "region": "asia-south1" } },
  { "source": "**", "destination": "/index.html" }
]
```

There is **no load balancer and no Cloud Armor**.

The Spell Bee Examiner is not affected: its renderer ships inside the installer,
published to GitHub Releases, and it authenticates with tokens rather than
cookies.

## Consequences

**Cost.** Hosting is free at this volume — 10 GiB of storage and 360 MB/day of
transfer, against a bundle of a megabyte or two served to a few dozen staff.
Custom domain and managed TLS are included. The $263/year load balancer is
deleted from the plan, as is the Cloud DNS zone, since Firebase handles the
domain.

**Correctness.** One origin. No CORS layer, no preflight on every request, and
the session cookie is first-party and stays that way.

**Operationally.** Atomic deploys with one-command rollback, and a preview
channel per pull request — a real gain for a design-heavy product, and not
something the load-balancer route offered.

**What we give up.** Cloud Armor, so no WAF and no IP allowlisting at the edge;
rate limiting has to live in the application. For an invite-only platform with
no public signup that is an acceptable trade, and adding a load balancer later
is additive rather than a migration.

Large objects must not travel through the rewrite — Hosting transfer is metered
and Cloud Run egress is paid twice. Answer sheets, word audio and exports go
direct to GCS over presigned URLs, which is already the architecture.

**What has to be proven, not assumed.** Deploying to Firebase Hosting from
GitHub Actions **without a service-account key**. The popular
`FirebaseExtended/action-hosting-deploy` wants a JSON key, which ADR 0004
forbids. `firebase-tools` honours Application Default Credentials, so
`google-github-actions/auth` over Workload Identity Federation followed by
`firebase deploy --only hosting --project` should work. This gets a throwaway
deploy during `SH-004` rather than a discovery at week 12. If it cannot be made
to work without a key, the fallback is serving the SPA from the FastAPI
container — same origin, same price, no CDN.
