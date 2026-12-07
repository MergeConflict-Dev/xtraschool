# OWASP ASVS Level 2 — the checklist

SH-007. What this platform does about each area of the standard, and what it
does not do yet.

The point of writing it down is the second half. Every line below that says
**Gap** is something a reader can argue with, which is the only way a
checklist is worth anything — a page of green ticks tells you nothing about
whether anyone looked.

**Version.** Organised by the fourteen chapters of **ASVS 4.0.3**. ASVS 5.0.0
(May 2025) reorganises the same ground into seventeen chapters and renumbers
every requirement; if a customer ever asks for a formal attestation it will
be against 5.0 and the mapping is work for that day. Individual requirement
numbers are deliberately not quoted here — a number copied from memory is
worse than no number, and the chapter is enough to find the clause.

**Level.** L2 is the right target: this is an application handling the
personal data of children, which ASVS puts above L1, and it is not a system
holding money or medical records, which is where L3 starts to pay for itself.

**When to re-read it.** Before each production release. SH-025 is the review
that does that for the Spell Bee surface; this document is its input, not its
replacement.

**Last reviewed 7 Dec 2026**, against `main` at `47fc2d8`. Written on
18 Nov, before the Evaluation module could upload, score or export anything;
this pass checks every chapter against the code as it now runs. Spell Bee is
in production by this date, so its gaps are no longer pre-release ones.

### Open gaps, most important first

| | Gap | Chapter | Task |
| --- | --- | --- | --- |
| ~~1~~ | ~~User, role, examiner and word changes are not audited~~ — closed 7 Dec | V4, V7 | SH-015 |
| 2 | Nothing alerts on a 5xx rate or on sign-in email failing; the API and portal report errors nowhere | V7 | SH-005 |
| 3 | No retention period; deleting a whole contest is the only deletion | V8 | SH-008 |
| 4 | No second factor for admins and organisers | V2 | — |
| 5 | The examiner installer and its updates are unsigned | V10 | — (decided) |
| 6 | No written threat model | V1 | — |
| 7 | No GitHub push protection; no required reviewer on production | V14 | — (decided) |

---

## Scope

Three things are in scope, and they do not share a boundary:

| | What it is | Reachable from |
| --- | --- | --- |
| **Portal** | React SPA on Firebase Hosting | the public internet |
| **API** | FastAPI on Cloud Run, `asia-south1` | the Hosting rewrite, and its own `*.run.app` URL |
| **Examiner app** | Electron, Windows only | the examiner's own laptop |

There is **no load balancer**, and therefore no Cloud Armor and no edge WAF
(ADR 0008). Everything an edge would have done — rate limiting, request
shaping — is done in the application or not at all. That trade was made
knowingly against a load of 30–50 users a year and is the single assumption
most worth re-testing if the platform ever grows.

---

## V1 — Architecture, design and threat modelling

**Partly met.** Decisions are recorded as ADRs in `docs/ADRs/`, each with the
context and the thing it gives up, and the authentication, session and
permission designs are written down in `docs/DEVELOPMENT.md` §3. Components
are separated: routers never touch the database, services never build HTTP
responses.

**Gap.** There is no written threat model — no list of actors, assets and
abuse cases. The ADRs record what was decided, not what was feared. For a
system this size the honest answer is that the threat model lives in people's
heads, and the first time that costs something will be when a new developer
has to guess at it.

---

## V2 — Authentication

**Met for what exists.**

- Passwords are hashed with **Argon2id** (`security/passwords.py`); nothing
  reversible is ever stored.
- Minimum length **12**, no character-class rules — a length floor, which is
  the modern guidance and the one people can actually follow.
- Sign-in is rate limited in the application: **5/minute/IP** and
  **10/hour/account** (`settings.py`, enforced in `services/auth.py`). In the
  app rather than at the edge because ADR 0008 removed the edge.
- Password reset is a **single-use link, 30 minutes**, delivered by email;
  only its hash is stored. The response is 202 whether or not the address
  exists, so the endpoint cannot be used to enumerate accounts.
- First sign-in forces a password change (`must_change_password`).
- Examiners authenticate by **email OTP** rather than a password (ADR 0003),
  with their own request throttles.

**Gap.** No second factor for organisers or administrators. L2 does not
require MFA of every user, but an admin account on this platform can read
every child's name and school, and today one leaked password is enough. The
cheapest honest answer is TOTP on the roles that hold `users:manage`.

---

## V3 — Session management

**Met.**

- Sessions are **server-side rows** in Postgres, not JWTs, so sign-out and
  device revocation actually revoke (ADR 0007 — there is no Redis to hold
  them in).
- Only the **hash** of the opaque cookie value is stored.
- **12 hours idle, 7 days absolute**, both enforced server-side.
- Cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` everywhere but local —
  local has no TLS, and a `Secure` cookie there fails silently.
- CSRF: a token bound to the session row, compared in constant time against
  the `X-CSRF-Token` header on every unsafe method (`api/deps.py`).

**Known and accepted.** The session cookie cannot use a `__Host-` prefix. The
deployed name must be `__session`, because that is the only cookie Firebase
Hosting forwards to a Cloud Run rewrite, and the prefix is a second fixed
name for the same cookie. It becomes available only if the API moves off the
rewrite, which would reverse ADR 0008. The reasoning is in `api/deps.py` so
it is not rediscovered as a bug.

---

## V4 — Access control

**Met.**

- A **permission matrix** maps each role to a frozen set of permissions
  (`security/permissions.py`). Call sites name permissions, never roles, so
  adding a role cannot silently widen an endpoint.
- Deny by default: a route with no `require(...)` dependency is unreachable
  by an unauthenticated caller because the session dependency refuses first.
- Checks are server-side only. The portal hides what a user cannot do; it is
  never what stops them.

- Deleting a contest outright is a permission of its own,
  `EVALUATIONS_DELETE`, held by the global Admin alone; removing students
  from a master is `STUDENTS_REMOVE`, which an evaluator does not hold even
  though they may edit students.

**Audit log: built for contests and for the platform.** `audit_log`
(SH-015) is append-only by trigger — an UPDATE or DELETE is refused by the
database, not by convention — and each line is written in the same
transaction as the change it records, with the actor taken from the
session. It covers what decides a result: the master, folders, papers and
rubrics, labels, bundles and pages, scoring runs, every human-check
decision, exports, and deleting a contest.

**Closed 7 Dec: the platform's lines.** Outside any contest, the same table
now records adding, editing, disabling, enabling and removing a user; every
change of roles, as what was taken and what was given, by contest name;
an examiner's self-signup (by "System", since nobody is signed in); an
organiser revoking an examiner's laptop; and adding, editing, withdrawing
and importing words. A save that changes nothing writes nothing. Admins
read them at **Admin → Audit log** (`GET /api/audit`, AUDIT_READ), apart
from any contest's own log.

---

## V5 — Validation, sanitisation and encoding

**Met.**

- Every request body and query string is a **Pydantic model**; unknown fields
  are rejected, not ignored.
- All SQL goes through SQLAlchemy's expression language. There is no string
  interpolation into SQL anywhere; the one piece of literal SQL in the
  codebase is `SELECT 1` in the readiness probe.
- Sort and filter inputs are **whitelists**, not pass-through: an unknown
  sort key is a 422, never an expression handed to the database.
- React escapes by default and there is no `dangerouslySetInnerHTML` in the
  portal.
- A **content security policy** now backs that up rather than relying on it —
  see V14.

---

## V6 — Stored cryptography

**Met for what exists.** Argon2id for passwords; secrets generated with
`secrets.token_urlsafe` and stored only as hashes (session cookies, reset
tokens, examiner refresh tokens); no home-made cryptography anywhere.

On the desktop, the examiner's token is encrypted at rest with Electron's
`safeStorage`, which on Windows is DPAPI keyed to the logged-in account
(`apps/examiner/src/main/secrets.ts`). Its limit is written down where it is
implemented: it defends against a copied file, not against code running as
that user.

---

## V7 — Error handling and logging

**Partly met.**

- Errors are **RFC 7807** problem documents with a stable machine-readable
  `code`. The 500 handler deliberately says nothing about what failed; the
  traceback goes to the log, with the request id.
- Logs are structured JSON (structlog) with a request id that follows a
  request into a Cloud Task and back out.
- Health and readiness are excluded from the access log — otherwise they are
  most of the billed volume.

**Gap.** Two:

1. ~~Platform actions are not audited~~ — closed 7 Dec (V4).
2. No alerting. Nothing pages anyone on a 5xx rate or on OTP email failure,
   so a broken sign-in flow is discovered by an examiner telephoning
   somebody. That is **SH-005**. It was scheduled before the Spell Bee
   release, and Spell Bee shipped without it.

   *Built 7 Dec, not yet live.* The alerts are in
   `infra/terraform/env/monitoring.tf` behind `enable_alerts`, which waits
   on a hand-applied platform stack (the Terraform README has the steps).
   The API and the portal can now report errors to Sentry, as the examiner
   app already could, scrubbed of anything that names a person
   (`api/error_reporting.py`, `web/src/errorReporting.ts`). Each is off until
   it is given a DSN, which is a data-protection decision rather than a
   configuration one (V8).

---

## V8 — Data protection

**Partly met.** The API answers `Cache-Control: no-store` by default, so a
browser does not keep a page of children's names in its disk cache. Data
collected is already minimal by design: roll number, name, school, state,
class, and images of the child's own work.

**One deletion path exists.** A global Admin can delete a contest
(`DELETE /api/evaluations/{id}`): its students, sheets, marks and reports go
in one transaction, and a task then removes every stored file under the
contest's prefix. The name must be typed to confirm, it is refused while a
scoring run is in progress, and it is audited.

**Gap.** Retention is **SH-008**: there is no 24-month default, nothing
deletes a contest because it is old, and there is no per-contest export of
a child's data on request. Until then the honest statement is that nothing
is deleted unless an administrator deletes the whole contest.

---

## V9 — Communication

**Met.** TLS is terminated by Firebase Hosting and by Cloud Run; neither can
be configured to accept plaintext, and neither serves a weak protocol
version. HSTS is now sent explicitly by both, one year with
`includeSubDomains`.

No `preload`. That is a submission to a list compiled into browsers, it
applies to a whole domain, and it is close to irreversible — it should be
made deliberately for the real domain, not implied by a header on a
`*.web.app` name.

The database is reached over the **Cloud SQL unix socket**, not over the
network, so there is no database port exposed to anything.

---

## V10 — Malicious code

**Partly met.** Dependencies are pinned and lockfiles committed. Nothing is
fetched at build time except Piper's binary and voice, which are checked
against recorded digests. Dependency scanning now runs — see V14.

Where a parent package pins a vulnerable child, the fixed version is forced
in `pnpm-workspace.yaml` under `overrides`, each with the advisory and the
condition for dropping it. As of 7 Dec: `cross-spawn` (under eslint) and
`tar` (under electron-builder and node-gyp), checked by building the
installer.

**Gap, corrected 7 Dec.** This section used to say the installer is
code-signed. It is not, by decision: a certificate costs more per year than
this program justifies (`release.yml`, `electron-builder.ts`), and SH-022
trains examiners through the SmartScreen warning instead. Two consequences
follow and both are accepted rather than solved:

- **Updates are not signature-checked** (`verifyUpdateCodeSignature:
  false`). An update's integrity rests on HTTPS to GitHub Releases and the
  SHA-512 in `latest.yml`, which come from the same place. So **whoever can
  publish a release can run code on every examiner's laptop.** The guard is
  that production releases come only from `v*` tags, which only the core
  team can push (V14).
- No signed commits, and no provenance attestation on the installer. The
  supply chain is trusted rather than verified.

---

## V11 — Business logic

**Met for what exists.** The limits that exist are deliberate rather than
incidental: login throttles, OTP request throttles, a per-address email rate
limit, pagination caps, and row ceilings on the Excel exports (20 000
sessions, 2 000 with the per-word sheet) so one click cannot ask the database
for a year of data at once.

The Evaluation module added its own:

- A scanned bundle is at most **200 MB**, checked on the server once the
  file has arrived and before anything opens it.
- The merged report as a PDF holds at most **5,000 students**, because it is
  drawn inside the request; past that the answer is a 422 that says to
  narrow it or use Excel.
- A contest cannot be deleted while a scoring run is in progress.

**AI marks are validated, not trusted.** The model's reply is parsed into a
strict schema (`services/scorer.py`): unknown fields are refused, every
criterion must be one the paper has, every mark must lie between 0 and that
criterion's maximum, and the reasons and note are length-capped. A reply
that fails is an error and stores nothing. A child's sheet can carry text
addressed to the model; the schema bounds what such text can achieve to a
mark the criterion already allows, and the human check is where a wrong one
is caught.

---

## V12 — Files and resources

**Met for what exists, as of 7 Dec.** Scanned bundles are now uploaded
(PT-012): a PDF goes straight to storage on a signed URL, and the API opens
it only in the intake task. Student masters are parsed in memory. The
examiner app sends JSON.

- Every key is **built from typed ids**, never from caller input
  (`services/storage.py`). There is no function that signs a URL for a path
  somebody supplied, so traversal is unrepresentable rather than filtered.
- An upload URL is **bound to its content type**, and the extension in the
  key comes from that type rather than from a filename. Without the binding,
  whoever holds the URL can store an HTML document at a key the rest of the
  system believes is a photograph.
- Accepted types are an **allowlist**: PDF for a scanned bundle; JPEG, PNG
  and WebP for images. A page image is written by the intake task, never
  uploaded.
- The **media bucket** — answer sheets, exports — has **uniform access and
  public access prevention enforced**, and CORS allows only the origins that
  need it.
- Word recordings live in a **second bucket that is public to read**, and are
  served without a signature. It holds nothing but synthetic speech of
  dictionary words, generated once and byte-identical on every laptop; no
  personal data is written there, which is the reason it is a separate
  bucket rather than a prefix in the one above. Relaxing public access
  prevention for a prefix relaxes it for every object beside it, and the
  object beside it is a photograph of a child's work.
  The binding is `roles/storage.legacyObjectReader`, **not**
  `roles/storage.objectViewer`: the latter carries `storage.objects.list`,
  which would publish an index of the national word bank. Without it, a
  recording is reachable only by someone who already holds the word's UUID,
  and UUIDs come only from the authenticated API.
  This replaced per-object signing, which cost a round trip to IAM apiece
  (there is no private key — ADR 0004) and made a 12,485-word sync spend
  about twenty minutes signing before a laptop had downloaded anything.
- URLs are **short-lived**: five minutes to upload, fifteen to download.
- Filenames reaching `Content-Disposition` are sanitised, because a quote or
  a newline in one is a header injection.

**Closed: the size of an upload.** A signed PUT cannot cap the number of
bytes that arrive, so the cap is enforced after arrival: when the upload is
confirmed the API asks storage for the object's size and fails the bundle
past **200 MB** before anything reads it (`services/intake.py`).

**Opening an untrusted PDF.** The intake task opens it with pdfium. A file
that is not a PDF, is damaged or is password-protected fails the bundle
with a sentence saying so. Every page is rendered at a fixed long side, so a
page declaring enormous dimensions costs the same memory as an A4 one.

**Residual.** No cap on page count other than the size cap; pages are
worked through in chained tasks, so a very long bundle is slow rather than
fatal. And pdfium is native code parsing a hostile format: it stays safe
only as long as `pypdfium2` stays current, which `pip-audit` and Dependabot
watch.

---

## V13 — API and web service

**Met.** One envelope for every response and one problem shape for every
error. Pagination is keyset with a mandatory tiebreaker, so a page cannot
silently skip a row. The OpenAPI schema is generated from the code and the
TypeScript client is regenerated from it in CI, so a client that compiles
against an endpoint that no longer exists fails the build rather than a user.

Interactive docs are **off in production** — the schema is published to the
client generator, which does not require it to be on the internet.

---

## V14 — Configuration

**Met, as of SH-007.**

- **Secrets** live in Secret Manager and are mounted into Cloud Run as
  environment variables. Terraform creates empty secret containers and never
  holds a value; the sole exception is the database password, which it
  generates. **No service-account JSON key exists anywhere** — deployment is
  Workload Identity Federation (ADR 0004), which is also why there is no key
  that could leak from GitHub.
- **Content security policy** on the portal: `default-src 'none'`, no
  `unsafe-inline`, no `unsafe-eval`, the one inline script allowed by hash
  (`apps/web/firebase.json`). Verified by serving the built bundle under
  exactly those headers in a real Chromium: zero violations. `apps/web/src/
  security.test.ts` keeps the hash and the policy from drifting.
- The API sends its own headers for the same reasons, because it is also
  reachable directly on its Cloud Run URL
  (`api/security_headers.py`): `nosniff`, `no-referrer`,
  `frame-ancestors 'none'`, `Cache-Control: no-store`, and HSTS everywhere
  but local.
- **Dependency scanning**: Dependabot for four ecosystems, grouped weekly
  (`.github/dependabot.yml`), plus `pip-audit` and `pnpm audit` as a required
  check and a Monday cron (`.github/workflows/security.yml`). Both were clean
  when this was written. **`pnpm audit` then failed on every push until
  7 Dec** — one critical and 22 high advisories in `cross-spawn` and `tar`,
  both pulled in by tools rather than shipped code — and nobody acted on a
  red check. Fixed by the overrides in V10. Seven moderate advisories
  remain, below the `high` threshold. The same day `pip-audit` went red on
  eight new advisories in `filelock` 4.2.7, a dev-only dependency of
  pre-commit; upgraded to 4.3.3. A red Security check is now to be treated
  as a stop, not as background.
- **Secret scanning**: `gitleaks` over the whole history in CI, and over the
  staged diff in `pre-commit`. `.gitleaksignore` carries a reason for every
  suppression.
- The **deploy smoke test** asks the running portal and the running API for
  their headers after every deploy. Configuration that is only checked at
  build time is configuration that silently stops being deployed.

**Gaps.** Two, and both cost something:

1. **GitHub push protection is not on.** It is the one item in SH-007's
   acceptance that cannot be done in the repository: this is a private repo,
   and secret scanning with push protection on private repositories needs
   **GitHub Secret Protection**, billed per active committer per month. The
   gitleaks job is the substitute and it catches a secret *after* the push
   rather than refusing it. Worth buying only if the committer count stays
   small; worth deciding deliberately rather than by default.
2. **The `production` GitHub Environment has no required reviewer.** GitHub's
   free plan does not offer one on a private repository. Accepted on
   2026-11-19: the environment is restricted to `v*` tags, so the gate is
   "who has write access", which is the core team. Revisit if that grows --
   the Team plan adds the reviewer with no code change.

---

## Not yet assessed

The **examiner desktop surface** — token storage, the sync endpoints, the
session upload, installer signing and the update feed — is assessed by
**SH-025**, with this document as its starting point. It is listed here so
that nobody reads the chapters above as covering it. Spell Bee is in
production as of this review; if SH-025 was not carried out before that
release, it is now overdue rather than upcoming. Examiner self-signup
(ADR 0009) belongs to it too.
