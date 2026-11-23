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

**Gap.** No audit log (**SH-015**, Backlog). Today there is no durable record
of who changed a role, deleted a word or revoked a device. Login attempts and
email sends are recorded, which is not the same thing. For a system that
decides contest results this is the gap most likely to matter in an argument
about what happened.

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

1. No audit log (SH-015), as above.
2. No alerting. Nothing pages anyone on a 5xx rate or on OTP email failure,
   so a broken sign-in flow is discovered by an examiner telephoning
   somebody. That is **SH-005**, scheduled before the release.

---

## V8 — Data protection

**Partly met.** The API answers `Cache-Control: no-store` by default, so a
browser does not keep a page of children's names in its disk cache. Data
collected is already minimal by design: roll number, name, school, state,
class, and images of the child's own work.

**Gap.** Retention and deletion are **SH-008** (Backlog): the 24-month
retention default, the per-evaluation export, and the deletion job all still
have to be built. Until then the honest statement is that nothing is ever
deleted.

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

**Gap.** No signed commits, and no provenance attestation on the published
installer. The installer is code-signed (SH-024), which is the part that
matters to a Windows user; the supply chain behind it is trusted rather than
verified.

---

## V11 — Business logic

**Met for what exists.** The limits that exist are deliberate rather than
incidental: login throttles, OTP request throttles, a per-address email rate
limit, pagination caps, and row ceilings on the Excel exports (20 000
sessions, 2 000 with the per-word sheet) so one click cannot ask the database
for a year of data at once.

---

## V12 — Files and resources

**Partly met.** Nothing uploads a file yet — the examiner app sends JSON and
the portal's imports are parsed in memory — but SH-017 has now built the way
one will, so the answers exist to be checked rather than promised.

- Every key is **built from typed ids**, never from caller input
  (`services/storage.py`). There is no function that signs a URL for a path
  somebody supplied, so traversal is unrepresentable rather than filtered.
- An upload URL is **bound to its content type**, and the extension in the
  key comes from that type rather than from a filename. Without the binding,
  whoever holds the URL can store an HTML document at a key the rest of the
  system believes is a photograph.
- Accepted types are an **allowlist**: JPEG, PNG, WebP.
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

**Gap.** A signed PUT cannot cap the number of bytes that arrive — that
needs a POST policy document, which browsers upload very differently. The
size limit therefore belongs to the intake job (**PT-012**), which is also
where the file is first opened and found to be a 4 GB zip rather than a
photograph. Until PT-012 exists, so does this gap.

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
  when this was written.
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
that nobody reads the chapters above as covering it.
