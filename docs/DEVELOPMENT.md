# ExtraSchool Talent Platform — Development Document

Version 1.1 · 3 November 2026 · Merge Conflict Studios
Systems covered: **Talent Portal** (web) and **Spell Bee Examiner** (desktop)

---

## 1. Purpose and scope

Two products share one backend:

| System | Users | Stack | Delivery |
| --- | --- | --- | --- |
| **Talent Portal** | Admin, Organiser, Evaluator, Viewer | React 18 + TypeScript (Vite) · FastAPI · PostgreSQL 16 · GCS | Web app on GCP (asia-south1) |
| **Spell Bee Examiner** | Examiner | Electron 33 + React · local SQLite · same FastAPI | Signed installer for **Windows only** |

Portal modules: **Evaluation** (handwriting and drawing contests: barcoded sheets, AI marking, human check, results, merged report, audit) and **Spell Bee** (word list management: words, meanings, level, scope, Excel import/export, British-English audio).

Examiner app: email + OTP sign-in, word sync from the portal, one-student-per-session exam with Level 1 (audio only) and Level 2 (audio + meaning), examiner-only overlay excluded from screen capture, per-level summary uploaded to the portal.

**The app does not host, join or record calls.** The examiner runs the session on their own Teams or Zoom call and shares their screen; the app only drives the exam and plays the words. That is precisely why the overlay must be invisible to screen capture — it is the single feature the product rests on.

Out of scope for release 1: parent-facing results, messaging to parents, certificates, plagiarism detection, SSO, mobile apps, and any calling or conferencing feature.

**Build order:** Spell Bee ships first — the portal module, then the desktop examiner app, then a production release — before any Evaluation work begins. See §8.

Prototypes that define expected behaviour: `prototype/extraschool-evaluation-demo.html`, `prototype/spellbee-examiner.html`. Do not port their code.

---

## 2. Architecture

```
┌──────────────────────┐   HTTPS/JSON   ┌───────────────────────────────┐
│ Portal web (React)   │ ─────────────► │ FastAPI (api)                 │
└──────────────────────┘                │  auth · users · evaluations   │
┌──────────────────────┐   HTTPS/JSON   │  folders · rubrics · entries  │
│ Examiner (Electron)  │ ─────────────► │  scoring · reports · words    │
│  local SQLite cache  │ ◄───────────── │  examiner sync · results      │
└──────────────────────┘   sync deltas  └──────┬──────────┬─────────────┘
                                               │          │
                     ┌─────────────────────────┤          ├────────────────────┐
                     ▼                         ▼          ▼                    ▼
              PostgreSQL 16            Cloud Tasks ->     Google Cloud
              (Cloud SQL, also         Cloud Run handlers Storage (private
              sessions)                (score, export,    bucket, signed URLs)
                                        tts, labels)
                                                               │
                                                               ▼
                                                 Gemini on Vertex AI (asia-south1)
                                                 Google Cloud TTS (en-GB-Neural2)
                                                 SMTP host (OTP + password reset)
```

The examiner app is a participant in someone else's video call, never the host of one. Examiners run Teams or Zoom themselves and share their screen; the app drives the exam, plays the audio and hides the answer card from capture.

Principles: one API for both clients · the API never carries image bytes (presigned upload/download) · an entry is a **submission** of one or more sheets, identified by the code on its first (ADR 0011) · all slow work on the queue · every write audited · pagination on every list endpoint · idempotent background jobs.

### 2.1 Repository layout (monorepo)

```
extraschool/
  apps/
    api/            FastAPI application
    web/            Portal React app
    examiner/       Electron + React desktop app
  packages/
    ui/             Shared React components and design tokens
    api-client/     Generated TypeScript client from OpenAPI
    core/           Pure Python domain logic (rubric resolution, scoring maths, ranking, slicing)
  infra/
    docker-compose.yml, cloudrun/, terraform/, migrations/
  docs/
    DEVELOPMENT.md, DESIGN.md, ADRs/
```

### 2.2 Environments

| Env | Purpose | Data |
| --- | --- | --- |
| local (hybrid) | docker-compose for postgres 16 and valkey; a real GCP **dev** project supplies Cloud Storage, Vertex AI and Cloud TTS behind one service-account key | seeded demo data |
| staging | Cloud Run, Cloud SQL (small), fake scorer by default | anonymised copy |
| production | Cloud Run (api), Firebase Hosting (portal), Cloud Tasks, Cloud SQL Zonal, GCS | live |

Local development uses real Google Cloud for storage, Vertex AI and TTS so that signed URLs, IAM and model behaviour are exercised from day one; only Postgres runs in a container, because that is the part a stand-in gets right. The dev project carries its own budget alert.

### 2.3 Google Cloud services (everything in asia-south1)

Project `xtraschool-513706`, number `866045239944`.

| Concern | Service |
| --- | --- |
| API and web | Cloud Run, scaling to zero |
| Background work | **Cloud Tasks** pushing to Cloud Run handlers |
| Scheduled work | Cloud Scheduler |
| Database | Cloud SQL for PostgreSQL 16, Zonal, with backups |
| Sessions | a Postgres table — no in-memory store |
| Object storage (sheets, audio, exports) | Cloud Storage, private bucket, uniform access |
| Images and containers | Artifact Registry |
| Secrets (incl. SMTP credentials) | Secret Manager |
| AI scoring | Gemini on Vertex AI |
| Word audio | Cloud Text-to-Speech, generated once and cached in GCS |
| Logs, traces, metrics, alerts | Cloud Logging, Cloud Trace, Cloud Monitoring |
| CI/CD identity | Workload Identity Federation (GitHub OIDC, no service-account keys) |

Outside GCP by necessity: **GitHub** (source, CI, releases, installer hosting),
**Sentry** (crash reporting), and the **SMTP host** that sends OTP and
password-reset mail.

**Nothing bills by the hour unless it is doing work.** Spell Bee runs once a
year. That single fact shapes this list more than any technical preference, and
it is why three services a platform of this kind would normally carry are
absent:

| Absent | Would cost | Instead |
| --- | --- | --- |
| Memorystore for Valkey | **$280/year** | Cloud Tasks, Postgres sessions, no cache |
| External HTTPS Load Balancer | **$263/year** idle | Cloud Run's own URL, then a domain mapping |
| Cloud SQL HA (Regional) | +$110/year | Zonal, with backups and a rehearsed restore |

Prices are `asia-south1` list prices from the Cloud Billing Catalog API. Read
them yourself with `python infra/scripts/gcp_prices.py` — the pricing pages on
cloud.google.com render in JavaScript and third-party summaries run a year
stale. Check before changing any instance size.

**No VPC.** Dropping Memorystore removed the reason to have one. Cloud Run
reaches Cloud SQL over its native socket integration, and everything else over
public Google APIs with IAM. There is no subnet, no Private Service Connect
policy, no Direct VPC egress and no Cloud NAT — and so none of the failure modes
that come with them. See ADR 0007.

**Background work is an HTTP handler, not a worker.** A job is a POST to an
authenticated Cloud Run endpoint, enqueued through Cloud Tasks, which owns
retries, backoff, rate limiting and scheduling as queue configuration. The
application depends on a `TaskQueue` port with two adapters: `CloudTasksQueue`
when deployed, and `InlineQueue` locally, which runs the handler in-process so a
failing job fails in the test with a stack trace. Nothing is running at 3 a.m.
in July.

---

## 3. Backend (FastAPI)

### 3.1 Conventions
- Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2 (async), Alembic, `google-cloud-tasks`, httpx.
- Layering: `routers/` (HTTP) → `services/` (use cases) → `repositories/` (SQL) → `models/`. Routers never touch SQLAlchemy directly.
- Every router depends on `require_role(scope)` which resolves the user, role grants and folder scope in one query.
- Responses use envelope `{ "data": ..., "meta": {...} }`; errors use RFC 7807 problem details with a stable `code`.
- OpenAPI is the contract; the TypeScript client in `packages/api-client` is generated in CI and committed.

### 3.2 Pagination, filtering, sorting (mandatory on every list)
- Cursor pagination by default: `?limit=25&cursor=<opaque>`; response `meta: { next_cursor, has_more, total? }`. Keyset on `(sort_key, id)`; `total` returned only when `include_total=true` (counted with a separate cheap query, cached 30 s).
- Offset pagination (`?page=&page_size=`) only for admin tables, up to `OFFSET_ROW_CEILING`. Built in `paginate_by_offset` (PT-040, for the portal's word table): a separate helper rather than a flag on the keyset one, it refuses above the ceiling with a 422 instead of getting quietly slower, and it counts fresh rather than from the 30 s total cache — for a numbered pager the total is not a figure on the page, it is which pages exist. The ceiling was 10k and is now 100k: the word list passed 10k on 2026-11-17 and the table stopped loading, and measuring the premise ("OFFSET gets slower with depth") on the real database disproved it — 31 ms for page 1 against 39 ms for the last, because every page was sorting the whole table. Migration 0011 indexed the sort; the ceiling now tracks the cost that does grow, the page-count `COUNT(*)`.
- Filters are explicit query params validated by Pydantic (`state`, `class`, `school`, `status`, `flag`, `q`). Free text `q` uses Postgres trigram `ILIKE` on indexed columns; never `%q%` on unindexed text.
- Sorting via `?sort=-total,name` whitelist per endpoint. Unknown field → 422.
- Max `limit` 200; default 25; lists above the offset ceiling are export jobs, not pages.

### 3.3 Authentication and authorisation
- Portal: email + password (Argon2id), server-side session in a Postgres `sessions` table (12 h idle, 7 d absolute), CSRF token for cookie sessions, login rate limit 5/min/IP + 10/hour/account, password reset by a one-time email link (30 min). The link carries a 256-bit random token stored as a SHA-256 digest, not a signed payload: a signature proves the link came from us, which is not the property that matters — a mailbox is forwarded, backed up and sometimes breached, so the link has to stop working once it is used, and only stored state can do that.
- Examiner: **email + OTP** (6 digits, 5 min, 3 attempts, 1 send/min) delivered over SMTP by the mailer in §3.8; on success issue a refresh token (30 d, rotated, revocable) + a short opaque access token (15 min, `EXAMINER_ACCESS_TTL_SECONDS`). **Not a JWT**, despite what this line said before PT-041: `security/tokens.py` settled that question and named this feature as the reason — a JWT stays valid until it expires, so revoking a stolen laptop would take effect up to fifteen minutes later, on the one feature whose point is that it does not. Both tokens are rows, stored hashed. Device record stored (name, OS, last seen) so an organiser can revoke a device. Examiner accounts are **self-service** (ADR 0009): a code request for an address that belongs to nobody creates the account and grants `examiner`, then sends the code. It only ever creates — an address already held by a user is treated as unknown, so an unauthenticated request can never add the role to an organiser's account — and `EXAMINER_SELF_SIGNUP=false` restores the organiser-only rule. Two consequences worth holding: the word list is readable by anyone who signs up, and ADR 0003's "tens of codes a month" ceiling no longer holds, so the mailbox's daily send cap is now on the sign-in path.
- Roles: Admin, Organiser, Evaluator, Viewer (given on the users screen), and Examiner (created by the desktop app's own sign-in, never offered on the portal). Judge was dropped on 2026-11-20 at the client's request; migration 0021 moved its grants to Viewer. Grants are `(user, role, evaluation_id|null)` in `role_grants`; null means every evaluation. Examiner can only read words and write exam results. Which contests it may run it reads at `/examiner/settings`, on its bearer token -- no new grant, and no permission check beyond holding a valid one, because refusing a signed-in examiner that list leaves them a setup screen with no buttons and nothing to explain why. Deciding those contests is `SETTINGS_WRITE`, held by Admin alone: an Organiser owns the word list, not the question of which contests happen.
- **The privilege matrix lives in `security/permissions.py`** (SH-014), as one table rather than a condition spread over forty routers. Routers ask for a `Permission`, never for a list of role names: role lists scattered through handlers are how a newly added role ends up with silent gaps, closed in some places and open in others. `test_permissions.py` is the readable statement of what each role may do.
- **That matrix is derived, not copied.** The requirements spec it is supposed to come from is not in this repository, so it was inferred from what each role exists to do and from the endpoint list in 3.4. It needs checking by somebody with the spec in front of them before the pilot.
- Every request logs `request_id`, user id, role, route, latency.

### 3.4 Domain modules and key endpoints

Auth: `POST /auth/login`, `/auth/logout`, `/auth/reset/request`, `/auth/reset/confirm`, `POST /auth/otp/send` (body: `email`), `/auth/otp/verify`, `/auth/token/refresh`, `/auth/devices` (list/revoke).

Users: `GET/POST /users`, `PATCH /users/{id}`, `POST /users/{id}/disable|enable`, `DELETE /users/{id}` (soft; audit lines keep the name), `GET/PUT /users/{id}/grants`.

Evaluations: `GET /evaluations` (search, year, module, status, state; cursor), `POST`, `GET /evaluations/{id}`, `PATCH`, `POST /{id}/archive`, `POST /{id}/finalise`, `POST /{id}/reopen`, `POST /{id}/master` (Excel/CSV upload, `?sheet=` and `?dry_run=` → per-row report → students matched on the client's REG NO + State › School › Class › Section folders), `GET /{id}/folders` (tree with counts), `GET /{id}/students` (paged, filters, `q`).

Question papers and rubrics (PT-017): a contest has several papers, each covering a set of classes (LKG -2, UKG -1, Class I 1 … XII 12; a class sits one paper) with its own criteria and total, so a student's sheet is marked on the paper of their class. `GET /evaluations/{id}/rubrics` (papers, and which class sits which), `POST /rubrics` (add), `POST /rubrics/standard` (load the Doodles Derby set on a new drawing contest), `PUT /rubrics/{rubric_id}` (save; edits the current version in place until it has marked a sheet, then makes the next version and the old one's sheets count as `stale`), `DELETE /rubrics/{rubric_id}` (only when nothing was marked on it), `GET /rubrics/{rubric_id}/versions`. Handwriting passages come later: `GET/PUT /{id}/passages`. Drawing reference images are not planned -- dropped on 29 Nov 2026 with the rest of calibration (PT-028, PT-030).

Barcodes: `POST /{id}/barcodes/print` → job → PDF in GCS, `GET /{id}/barcodes/runs`.

Batches (PT-012, built): the client's scanner makes **one PDF per bundle**, so a batch is one PDF and its page order is the scan order — the `batch_id`/`sequence` scheme below was for separate images and is not needed for PDFs. `POST /{id}/batches` (filename, size → batch + presigned PUT straight to GCS), `POST /{id}/batches/{b}/uploaded` (checks the object, queues `read_batch`), `GET /{id}/batches` (progress), `GET /{id}/batches/{b}` (every page and its fate). `read_batch` reads 25 pages per task — pdfium renders at 200 dpi, zxing-cpp reads the QR, page and thumbnail stored as JPEG — and groups by ADR 0011: a matched code opens an entry; in handwriting an uncoded page joins the open one; an unknown REG NO or a foreign code closes it. Limits: 200 MB, 600 pages. Entries (PT-013, built): `GET /{id}/entries` lists tiles of four kinds — `matched` and `duplicate` (an entry; duplicate when the student has more than one, all shown) and `unknown` and `no_code` (a sheet that joined nobody) — with `kind`, `q` (name, REG NO, school, file), `sort` (newest, oldest, name, school) and numbered pages of 24; `GET /{id}/entries/counts`; `GET /{id}/entries/{e}` (pages and the student's other entries); `DELETE /{id}/entries/{e}`; `POST /{id}/entries/{e}/keep` (removes the student's others); `GET /{id}/sheets/{s}` (with the student whose page came before it); `POST /{id}/sheets/{s}/assign` (handwriting joins the student's entry, drawing starts its own); `DELETE /{id}/sheets/{s}` (loose pages only); `GET /{id}/students?q=` for the assign picker. Images are presigned GET URLs in the responses, signed concurrently per page — never bytes through the API — and the portal refetches every 10 minutes, inside the 15-minute lifetime; the portal CSP allows `img-src https://storage.googleapis.com`. Scoring status and the score sort arrive with PT-019. One student's sheets (built): `POST /{id}/students/{student}/sheets` (multipart `file`: a PDF of up to 12 pages -- one for drawing -- or a JPEG/PNG/WebP photo, 10 MB; `?override=`) reads each page in the request with the bundle reader's rendering and QR code. If a page carries someone else's label, a REG NO not in the master, or no page carries this student's, it returns `saved: false` with `warning` and what each page said, and stores nothing; with `override=true` it saves anyway. Saved as a one-file batch (status done; a photo kept as a PDF) and one entry for the student, duplicate if they had one; each sheet keeps its QR text and REG NO, `joined_by` = code (their label), position (unlabelled behind it) or person (assigned against the label). Labels browsing: `GET /{id}/labels/students` (state, school, coordinator, `q`; 24 a page, print order) returns each student with the label's QR as an SVG data URI; `labels.pdf?reg_no=` prints one student's label. Audit (PT-036, built): `GET /{id}/audit` (actor, action or family, from, to, q; 50 a page, newest first), `GET /{id}/audit/options`, `GET /{id}/audit.csv` -- AUDIT_READ, admins. Overview (PT-037, built): `GET /{id}/overview` -- students, received, marked (on the current paper), checked (a settled decision), progress by class, needs-attention counts, the human check rule and how many are in it, and the last eight audit lines when the caller may read the log. Reconcile (PT-015, built): `GET /{id}/reconcile` — students, received, missing, duplicates (students with more than one entry), loose unknown and unlabelled pages, and tallies by school and by coordinator; `GET /{id}/students` (PT-007) — the master with each student's entry count, filtered by `q`, `state`, `school`, `coordinator` (empty for none) and `status` = received|missing|duplicate, numbered pages; `GET /{id}/students.csv` — the same as a UTF-8 CSV with a BOM, cells that would be formulas escaped. Coordinator mobiles appear only for STUDENTS_WRITE. Schools upload one at a time, so uploading the master again re-matches loose `unknown_student` sheets whose REG NO is now there (`reconcile.rematch_loose`, inside the import, so a dry run reports `rematched`); in handwriting the unlabelled pages that followed it join too. Duplicates and loose pages are resolved on the entries screen. Per-image entries, as first designed: `POST /{id}/entries/upload-url` (presigned PUT, returns `entry_id`; body carries `batch_id` and `sequence` — the operator's scan order, fixed before the first upload starts, because uploads run four at a time and arrival order is not scan order), `POST /entries/{id}/complete` (queues intake: decode barcode, match, hash, thumbnails), `GET /{id}/entries` (filters: kind=matched|flagged|duplicate|unknown|nocode, status, `q`, sort; cursor), `DELETE /entries/{id}`, `GET /{id}/reconcile` (counts + missing/duplicate/unknown lists, paged), `POST /entries/{id}/assign`, `POST /entries/{id}/keep` (resolve duplicate).

Evaluation runs (PT-022, built): every submission is `pending`, `scored` (on its paper's current version), `stale` (marked only on an earlier version), `no_paper` (its class sits no paper) or `duplicate` (the student has more than one; Reconcile decides) — worked out from the marks, never stored. `GET /{id}/evaluate?folder=` (those counts, and the quote for marking the pending and the stale — submissions, sheets and what it will cost — **before** anything starts, with the scorer, whether it is the stand-in, the spend cap, and the last five runs), `POST /{id}/evaluate` (`{kind: pending|stale, folder_id?}` → a run; one at a time per contest, a partial unique index; 409 when nothing is waiting or the contest is not open), `GET /{id}/runs/{run_id}` (progress, cost, the first 20 failures with why), `POST /{id}/runs/{run_id}/stop`, `GET /{id}/evaluate/entries?q=&state=&page=` ("Check a student": each submission's state, paper, marks out of what, flags), `POST /{id}/entries/{entry_id}/evaluate` (mark one now; idempotent per version). **A run is one batch** of 100, 250, 500 or 1,000 submissions (`batch_size`, oldest upload first), so a season of 20,000 is never one press: the overview's `?batch=` quotes the next batch (its pages counted, not averaged) and everything waiting, with how many batches that is, and each run keeps its `sheets` and `quoted_usd` beside `cost_usd`. A run fixes its list of submissions (`scoring_run_items`) when it starts and is worked by a chain of `score_run` tasks, `SCORING_CHUNK` (10) submissions each, like `read_batch`; each submission commits on its own, so Stop takes effect at the next one. One that cannot be marked is recorded `failed` with the reason and stays pending for the next run. A run stops itself at `SCORING_RUN_CAP_USD` (50) spent, and stops with a reason if the scorer or storage cannot be set up rather than staying `running`. Re-evaluating adds marks on the current version; the earlier ones are kept.

Human check (PT-024, built): a contest's **rule** (`human_check_rules`, one row, defaults top 10 per class + everything the AI flagged + a 5% sample) picks the *slice* of scored submissions a person must look at: the top N of each class, state or the whole contest ranked by the AI's marks as a share of the paper's total with SQL `RANK` (ties share a rank, so both or neither are in), the AI's flags, and a sample picked from a hash of the entry id so it does not move between loads. Every decision is a row in `mark_reviews` -- accepted, changed (marks + total + reason), flagged (note) or confirmed -- added, never edited, so the newest is in force and the rest are the history; a decision belongs to one `ai_results` row, so a sheet re-marked on a new paper version comes back to be checked. `GET /{id}/human-check?folder=` (rule + counts: in the check, to check, checked, flagged, outside, confirmed, not marked yet, why), `PUT /{id}/human-check/rule` (RUBRIC_WRITE), `GET /{id}/human-check/queue?show=&why=&q=&sort=&page=` (cards: AI and final total, rank and what it is within, why, status), `GET /{id}/human-check/entries/{e}` (criteria with AI mark, reason and final mark; AI note and confidence; history), `POST /{id}/entries/{e}/accept`, `POST /{id}/entries/{e}/marks` (reason required when the marks differ; the same marks as the AI's is an accept), `POST /{id}/entries/{e}/flag` (note required) -- each carries the `ai_result_id` it was made about and is refused if the sheet was marked again since -- `POST /{id}/human-check/accept-all?folder=` (left to check and not AI-flagged) and `POST /{id}/bulk-confirm?folder=` (everything outside the check), each one `INSERT ... SELECT` sharing a `bulk_id`, so the press is one decision in the history. Writes need HUMAN_CHECK and an open contest. The rule is per contest for now; per folder when a client asks for it.

Merged report PDF (PT-033, built): `GET /{id}/report.pdf` with the report's filters -- RESULTS_EXPORT; drawn by reportlab (`services/report_pdf.py`), no browser or system fonts; built in the request, so capped at `report_pdf.MAX_ROWS` (5,000, about 240 pages in ~5 s) with a 422 past it, and `pdf_row_limit` on `GET /{id}/report`; rows go in 50-row tables because reportlab re-measures a table at every page split, and pages after the first draw the column headings themselves; audited as `export.report` with `format: pdf`. Per folder through `folder=`, as everywhere. Results (PT-026, built): `GET /{id}/results?paper=&rank_by=class|state|overall&folder=&q=&page=` -- one paper at a time, because a paper decides the columns (its criteria and total); the paper tabs list every paper, youngest classes first, with how many are marked. Rows are the submissions scored on the paper's current version, with **final** marks (a person's where the human check changed them, else the AI's), ranked with SQL `RANK` on the final total within each class (default), state or the whole paper -- equal marks share a rank -- and within the folder when one is given; 50 a page. The response also counts what is not marked yet on that paper, what is flagged for the organiser and not resolved, and what a person changed. `GET /{id}/results.xlsx?rank_by=&folder=` (RESULTS_EXPORT) -- a sheet per paper (rank, REG NO, name, class, school, state, each criterion, total, out of, AI total, status), cells that would be formulas escaped, written in the request with openpyxl's write-only mode; it moves to a worker and a signed URL if it is ever measured slow. Merged report (PT-031, built): `GET /{id}/report` -- every scored submission across papers, compared by **percentage** of its paper's total (final marks as in Results), with filters `state`, `class` (a class number), `school`, `status`, `flag` (an AI flag or `any`), `q`, and `top_n` + `top_scope` (class, state, school, overall) by SQL `RANK`, so a tie at the cut-off keeps everyone in it and `tied_groups` says how many groups ran over. Six figures over the filtered population (students, average, spread as the standard deviation, highest, where the top 5% starts -- the 95th percentile -- and how many a person checked), filter options, 50 rows a page with rank, rank within the scope, paper, final, out of, %, AI, change, flags, who checked it, status; `showing` is the filters in words. `GET /{id}/report.xlsx` takes the same filters and writes them above the rows. Worked out per request -- no saved views or materialised KPI view until a client asks or it is measured slow. PDF export (PT-033) is not built: `POST /{id}/exports` (xlsx|pdf, scope + filters → job → signed URL), `GET /exports/{id}`.

Search: `GET /search?q=` (students, entries, evaluations within the user's scope; trigram indexes; ≤500 ms).

Audit: `GET /{id}/audit` (filters: actor, action, folder, date; cursor), `GET /audit/export`.

Spell Bee: `GET /words` (q, level, scope, sort, cursor, `updated_since`), `POST /words`, `PATCH /words/{id}`, `DELETE /words/{id}` (soft), `POST /words/import` (Excel → report), `GET /words/export`, `GET /words/{id}/audio` (signed URL to cached MP3), `POST /words/audio/regenerate`.

Platform settings: `GET /settings/spellbee` (which scopes an examiner may run; WORDS_READ, so an Organiser can open the Configure panel), `PUT /settings/spellbee` (SETTINGS_WRITE, Admin only; at least one scope, enforced by `min_length=1` as well as by the portal's checkboxes; audited as `spellbee.scopes_changed` only when the value actually changes). One row in `app_settings` keyed `spellbee.scopes`; an absent or unreadable row means both, because being unable to read the setting must not be the same as being told no contest may run. **The desktop app reads it through its own door**, `GET /examiner/settings` (bearer, beside `/examiner/sync`), not through the portal's: the two sign-in modes are separate route trees, and a cookie dependency cannot resolve a bearer token, so an examiner calling `/settings/spellbee` gets 401 -- which the app reads as "the portal could not be reached" and answers by offering every contest. Both doors read the same row through `settings_store`. The app asks **before the setup screen and before every next student**, not off the sync poll -- a Spell Bee is run on a video call, so the connection is a precondition of the exam.

Examiner sync: `GET /examiner/settings` (above), `GET /examiner/sync?since=<version>` (delta of words with `audio_url`, deleted ids, `server_version`), `GET /examiner/sync/status` (has_updates since version — lightweight, polled every 60 s), `POST /examiner/sessions` (upload a completed session: level counts, words asked, plays, timings; idempotent by client session id).

### 3.5 Background jobs (Cloud Tasks)
| Task | Trigger | Idempotency |
| --- | --- | --- |
| `intake_entry` | upload complete | entry id |
| `score_run` | evaluate run, then itself per chunk | (run id, chunk); each mark is (entry id, rubric version) |
| `rescore_top` | run end | run id |
| `export_results` | export request | export id |
| `print_labels` | barcode print | run id |
| `generate_word_audio` | word create/update | (word id, text hash) |
| `check_stale_rubric` | rubric save | evaluation id |
| `send_email` | OTP request, password reset | (address, template, nonce) |
| `purge_expired` | nightly | — |

Workers: concurrency configured per run; spend cap per folder pauses the queue; retries with exponential backoff; dead-letter queue inspected by admin.

**Every delivery claims its key in `task_runs` before it works, and the claim is a lease.** Cloud Tasks delivers at least once, so a second delivery of a key that is running gets 409 and is retried later. A claim still `running` after `TASK_CLAIM_LEASE_S` (960 s) belongs to a delivery that died -- the request timed out, the instance went away -- and the next delivery takes it over, conditionally and on the database's clock, so two retries cannot both win. Before this a dead delivery's claim was refused for ever, and a scoring run behind it sat at `running` with the contest unable to start another. **The timeouts nest, and the API refuses to start if they do not:** a scoring chunk's worst case (`GEMINI_TIMEOUT_S` 60 x 3 attempts + waits, x 2 rounds of 5 = ~6.5 min) < the Cloud Run request timeout (900 s, runtime.tf) = each task's `dispatch_deadline` (`TASK_DISPATCH_DEADLINE_S`, 900 s; Cloud Tasks' own default is 10 min) < the lease. A run that has marked nothing for `SCORING_STALL_S` (900 s) while still `running` comes back with `stalled: true`, and the Evaluate screen says so with the way out: Stop, then Evaluate.

### 3.6 AI scoring
Provider interface `ScorerProvider.score(pages, criteria, context)` returning a raw reply that `check_reply` validates against the paper (every criterion, none invented, nothing above its maximum). Two providers: `FakeScorer` (repeatable, free; local, tests, staging until switched) and **`GeminiScorer`** (PT-020, built; services/gemini.py): Gemini on Vertex AI, called over HTTPS as the API's service account through Application Default Credentials -- no API key (the `roles/aiplatform.user` grant is in terraform). One call per submission: the paper's criteria and the student's class and theme as text, each page shrunk to `SCORING_IMAGE_PX` (1024) on the longest side, a response schema whose criterion keys are an enum of the paper's keys, temperature 0. Retries 429/5xx twice with backoff; a refusal or a reply that is not the JSON asked for is a failure with the reason. Every reply keeps `_meta` -- the exact model version Google reports, a hash of the instructions (`PROMPT_HASH`), token usage, what the sheet cost at `GEMINI_PRICE_INPUT_PER_M` / `GEMINI_PRICE_OUTPUT_PER_M`, and seconds -- stored with the raw reply. Configuration: `SCORER=gemini`, `GEMINI_MODEL` (required; no default, because models retire), `VERTEX_LOCATION` (asia-south1, or `global`). Runs read and save one submission at a time but ask the model for up to `SCORING_CONCURRENCY` (5) at once within a chunk. **Quotes learn**: the price per page is the measured average of the model's last 200 marks once there are any (`runs.page_rate`), the estimate from the prices until then; a run's spend is what the replies say they cost. The instructions make it apply the rubric strictly -- each criterion marked only on its name and "look for" note, the maximum when fully met and in proportion below, the same work always the same marks -- because the client confirmed on 29 Nov 2026 that the system marks by the rubric and is not meant to match human grading. So there is no calibration against human judges (PT-030 removed) and no class-wise reference drawings or top-15% rescore (PT-028). Not built from the first plan: separate flag / score / rescore tiers (one call marks and flags), prompt caching (the instructions are short), handwriting transcription (PT-021).
### 3.7 Text-to-speech
**Superseded by ADR 0010.** Word audio is not generated in the portal and not
stored in Cloud Storage. The desktop app bundles Piper and synthesises each
word on the laptop as a session needs it, caching into the `audio` table it
already owns — so the exam runs with no network, no signed URLs and no TTS
key on fifty machines. `PT-039` is not being built, and `SH-017` is therefore
not on the desktop app's path.

One voice, `en_GB-alan-medium`, with the binary pinned to `rhasspy/piper`
2023.11.14-2: it is the last release shipping a standalone executable, and it
cannot load models trained with a later Piper. Changing the voice means
changing the integration, not the filename. `alan`'s dataset is "All Rights
Reserved" and fine for an internal tool, not for a product.

The portal's admin screen keeps browser `speechSynthesis` as a preview for
whoever is typing the list. The desktop app has **no fallback voice**: Piper
speaks every word or nothing does, which is why EX-017's pre-flight sound
check has to keep working.

`words.audio_key` and `audio_hash` stay null, and the sync contract keeps
`audio_url` and `audio_hash` because an installed app already speaks that
shape.

> **⚠️ BEFORE TAGGING A RELEASE — raise `PIPELINE` if the audio changed.**
>
> `PIPELINE` is a number in `apps/examiner/src/main/tts/piper.ts`, and it is
> part of every cached recording's filename. **Raise it in the same commit
> as any change to `tts/wav.ts` or `forSynthesis`.**
>
> A recording is cached under a hash of the voice, the pipeline number and
> the text. Change how a word is *processed* without moving that number and
> the filename does not move either, so every laptop that has already said
> the word plays the old recording for ever. Reinstalling does not help:
> the cache lives in the user data folder, which an installer deliberately
> leaves alone, exactly as it leaves the word list and unsent sessions.
>
> Two things catch a miss, and neither is a reason to skip this:
>
> - A test in `piper.test.ts` is pinned against the pre-padding hash, so the
>   number cannot silently return to where it was.
> - On startup the app compares its own version against
>   `app_state.audio_built_by` and clears the whole cache when they differ,
>   so a forgotten bump costs a needless regeneration rather than a wrong
>   word. That is the safety net, not the mechanism — it regenerates every
>   recording on every upgrade, where the number regenerates only what
>   actually changed.

### 3.8 Transactional email (SMTP)

One mailer service sends everything: examiner sign-in OTPs and portal password-reset links. It connects to the configured SMTP host on **port 587 with STARTTLS** — Cloud Run blocks outbound port 25, so 587 or 465 only. Host, username and app password live in Secret Manager and are never in the repo or in `.env` outside local development.

- Sends go through the `send_email` task with retry and exponential backoff, so a slow or rate-limited SMTP host never blocks a request. Retries are Cloud Tasks queue configuration, not library code.
- Templates are HTML + plain text, rendered server-side; the OTP template states the code, the five-minute expiry and that nobody from ExtraSchool will ever ask for it.
- Per-address rate limit of 1 send/min matches the OTP rule; a suppression list holds hard bounces.
- Local and test runs use a dev sink that writes `.eml` files to disk instead of sending.
- SPF and DKIM on the sending domain, and the provider's daily send cap verified before the pilot — a consumer mailbox typically allows a few hundred messages a day, which is ample for examiner sign-ins but must be checked, not assumed.

---

## 4. Database (PostgreSQL 16)

Core tables (all with `created_at`, `updated_at`; soft delete where noted):

- `users`, `role_grants`, `sessions`, `devices`, `otp_codes`
- `evaluations`, `folders` (self-referencing; `path` ltree or materialised text), `students` (unique `(evaluation_id, lower(reg_no))`; REG NO is the client's own number and what the QR carries), `print_runs`
- `rubrics` (one question paper: name, classes), `rubric_versions` (its criteria; immutable once used), later `passages`
- `entries`, `ai_results` (one per pass per rubric version), `final_scores` (append-only), `human_check_rules`, `human_check_queue`
- `runs`, `exports`, `audit_log` (built, SH-015, migration 0025: append-only by trigger -- UPDATE and DELETE raise, except the foreign keys' own SET NULL; `services/audit.note()` adds a line in the same transaction as the change, the actor taken from `session.info`, which `require()` sets; actions listed in `audit.ACTIONS`)
- `words` (soft delete, `version` bigint from a sequence for sync), `word_audio`, `exam_sessions`, `exam_session_words`

Indexes: `students(evaluation_id, unique_code)`, `students(evaluation_id, state_id, class)`, trigram on `students.name`, `students.school_id`; `entries(folder_id, status)`, `entries(student_id)`; `ai_results(entry_id, rubric_version_id)`; `final_scores(entry_id, created_at desc)`; `words(version)`, trigram on `words.word`, `words.meaning`; `audit_log(evaluation_id, created_at desc)`.

Rules: numeric marks `numeric(8,3)`; ranks computed in SQL with `RANK()` so ties share; all reads scoped by evaluation/folder in the query, never filtered in Python; migrations are forward-only and reviewed; nightly backups with 30-day retention and tested restore.

---

## 5. Portal frontend (React)

- React 19, TypeScript strict, Vite, React Router, TanStack Query (server state, cache keys per endpoint + params), React Hook Form + Zod, and the primitives in `packages/ui`.
- Three corrections to the original plan, made when `PT-047` built the shell. **React 19, not 18**: `packages/ui` declares `react@^19` as a peer and the examiner already runs it, so 18 would mean two Reacts in one monorepo. **No Tailwind**: `SH-009` shipped the design system as plain CSS with custom properties and `es-` classes, and adding Tailwind now would be a second styling system over the same tokens. **No Zustand yet**: the shell has no UI state that outlives a component — the session is a TanStack query and the theme is `packages/ui`'s. Add it when something actually needs it rather than carrying an unused dependency.
- Routes mirror the step flow: `/modules`, `/evaluations`, `/evaluations/:id/{overview|setup|students|barcodes|entries|reconcile|evaluate|human-check|results|report|audit}`, `/spell-bee`, `/admin/users`. Folder selection lives in the URL (`?folder=`).
- Lists: server-driven pagination, filters and sort in the URL (shareable, back-button safe); debounced search (300 ms); virtualised rows for tables above 200 rows; skeleton loading; empty and error states on every list.
- Uploads: presigned PUT directly to GCS with per-file progress, concurrency 4, retry; barcode decode happens server-side (client only previews thumbnails).
- Human check: prefetch next sheet image; keyboard shortcuts (A, N, P, F, H); optimistic update on accept/save with rollback on failure; images via signed URLs refreshed on 403.
- Performance budget: first load ≤ 250 kB gzipped JS, route-level code splitting, images lazy, LCP ≤ 2.5 s on 4G, Lighthouse ≥ 90.
- Accessibility: WCAG 2.1 AA; focus visible; all actions reachable by keyboard; table headers with scope; colour never the only signal.
- i18n ready (strings in `messages/en.json`), dates and numbers via `Intl`.

---

## 6. Examiner desktop app (Electron)

- Electron 45 + React (same `packages/ui`), `electron-vite`, TypeScript. Main process: window management, secure storage (`safeStorage`), SQLite via `better-sqlite3`, auto-update (`electron-updater`, unsigned — see packaging), content protection.
- **Content protection**: the examiner overlay is its own frameless always-on-top `BrowserWindow` with `setContentProtection(true)`, which maps to `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`, so screen sharing of the whole display never shows it. The stage is a normal window. Both windows talk over IPC (`contextBridge`, no `nodeIntegration`).
- **Minimum Windows 10 version 2004, build 19041.** Below that the flag silently degrades to `WDA_MONITOR` and the overlay renders as a **black rectangle** in the capture instead of disappearing. The word is not leaked, but a black box sits on screen in front of the students and the app looks broken, and the examiner has no way to tell. `EX-017` reads the build number and **refuses to start the session** below 19041 rather than warning.
- Microsoft is explicit that this API is **not a security feature** and not DRM; published bypasses exist. Our threat model is an honest examiner sharing their screen, not an adversary trying to capture the window, and the design should not claim more than that.
- Offline-first: words and audio cached locally (`words.db`, `audio/`); `sync?since=version` on launch, on the Sync button and when the 60 s status poll reports updates (badge "n new words — sync"). Exam sessions are written locally first and uploaded with retry; never lost on crash.
- Exam engine: pool = words of chosen level and scope; random draw without repeat within the session; 3-2-1 countdown then play; Level 2 reveals the meaning after the first play; Next, End Level 1 → Level 2, End session; summary with per-level counts and plays.
- Audio: play cached MP3 through an `<audio>` element; if a word has no audio yet, fall back to `speechSynthesis` en-GB and flag it for regeneration.
- Keyboard: Space play, N next, H hide/show overlay, Esc end-session dialog.
- **Pre-flight before each session**: choose the audio output device, play a test word, and show a checklist for the examiner's own Teams or Zoom call — share the whole screen, turn on "include system audio" so the student actually hears the word, and confirm the examiner card is absent from the share preview. Skipping system audio is the single most likely way a live session fails.
- Packaging: `electron-builder` on a `windows-latest` runner, NSIS target, **unsigned**, published to **GitHub Releases** which `electron-updater` reads directly as the update feed, channel per environment; crash reports via Sentry; logs in the user data folder with rotation.
- Security: tokens in `safeStorage`; no remote content loaded; CSP (a header in dev, a meta tag in the shipped build, because `onHeadersReceived` does not fire for `file://`); sandboxed renderers; `ipcRenderer` never exposed. The update feed is HTTPS, but **there is no signature check**: with no code-signing certificate there is no signature to check, and `verifyUpdateCodeSignature` is off.

---

## 7. Cross-cutting

### 7.1 Performance and optimisation
- API p95 ≤ 300 ms for list endpoints at 100k students; measured in CI with k6 against staging.
- Keyset pagination everywhere; counts cached; heavy aggregations (report KPIs) via materialised views refreshed on finalise and on a 5-minute schedule.
- No cache layer. At one event a year there is nothing hot enough to justify one; add it when a measurement, not an instinct, asks for it (ADR 0007).
- Image pipeline: 1024 px scoring copy, 320 px thumbnail, WebP, generated once; originals never served to the UI.
- Model cost: image cap, prompt caching, per-folder spend cap, batch API for overnight runs.
- DB: connection pooling (PgBouncer), `EXPLAIN` checks in review for new queries, no N+1 (SQLAlchemy `selectinload`).
- Frontend: TanStack Query stale-while-revalidate, prefetch next page, virtualised tables, memoised rows.

### 7.2 Security and privacy
- Children's data: only roll number, name, school, organiser, state, class; images of work only; per-evaluation export and deletion; retention 24 months default; provider contracts exclude training on submitted data; India-region hosting.
- Signed URLs 15 min; private buckets; TLS 1.2+; HSTS; secrets in Secret Manager; dependency scanning (Dependabot, `pip-audit`, `npm audit`); OWASP ASVS L2 checklist before release.
- The checklist is `docs/security/asvs-l2.md` (SH-007). It is kept as a list of what is true and what is missing, not a list of ticks, and it is the input to the pre-release review (SH-025).

### 7.3 Observability
- Structured JSON logs (structlog), OpenTelemetry traces (API → worker → model call), Sentry for errors on all three apps, dashboards: queue depth, scoring throughput, model latency and cost per folder, error rate, p95 latency.

### 7.4 Testing
| Layer | Tooling | Gate |
| --- | --- | --- |
| Python unit | pytest, hypothesis for ranking/slicing/word-diff | 90% on `packages/core` |
| API | pytest + httpx against a test Postgres; fake scorer | all endpoints incl. pagination edge cases |
| Frontend unit | Vitest + Testing Library | components and hooks |
| E2E | Playwright: sign-in → master → barcodes → upload → reconcile → evaluate → human check → report; examiner: OTP → sync → exam → summary | nightly + before release |
| Load | k6 on staging | p95 budgets |
| Golden sets | 30 handwriting sheets, 30 drawings with expected scores | every prompt or model change |
| Desktop | Playwright-Electron smoke; manual content-protection check on Windows, in Teams and Zoom | release |

### 7.5 CI/CD — GitHub Actions to Google Cloud

Source, CI, releases and installer hosting all live in one private GitHub repo. Nothing else holds credentials.

**Identity.** GitHub authenticates to GCP through **Workload Identity Federation** over OIDC. No service-account JSON key is ever created, stored as a repo secret, or rotated by hand. The only GCP value in GitHub is the workload-identity provider path, which is not a secret.

**On every pull request**
- ruff, eslint, `tsc --noEmit`
- pytest unit tests; API tests against a Postgres service container
- OpenAPI client drift check — fails if `packages/api-client` is stale
- Docker build (not pushed)
- `terraform plan` against the staging project, posted as a PR comment

**On merge to `main`** → GitHub Environment `staging`
- Build and push `api` and `web` images to Artifact Registry
- Run Alembic migrations as a Cloud Run Job and wait for success
- Deploy both services to Cloud Run; smoke test; shift traffic
- `terraform apply` for staging

**On a version tag** (`v1.2.3`) → GitHub Environment `production`, deployable only from `v*` tags (no required reviewer: the free plan does not offer one on a private repo)
- Promote the exact image digest already tested on staging — never a rebuild
- Migrations as a Cloud Run Job first, then a gradual traffic shift
- Rollback = route traffic to the previous Cloud Run revision, one command

**Branch protection on `main`:** PR required, one approving review, all checks green, no force-push. Two reviewers for `packages/core` and for anything under `infra/migrations`. Secret scanning with push protection is on.

**Electron releases.** A tag also triggers a `windows-latest` build: `electron-builder` produces the NSIS installer, signs it, and publishes it to **GitHub Releases**.

**The installer is deliberately unsigned.** Microsoft's documentation is explicit that EV certificates no longer grant SmartScreen reputation, and that reputation otherwise needs "several weeks and hundreds of clean installs from a wide audience." With 30–50 examiners a year that will never accumulate, so a $120–220 certificate would buy a prompt that still appears. Examiners click *More info → Run anyway*, and `SH-022`'s training says so with a screenshot.

Two consequences follow, and both are handled rather than discovered:

- `electron-updater` verifies the publisher of a downloaded update against the running app and refuses every update when there is nothing to verify. `verifyUpdateCodeSignature: false` is required, not optional.
- An unsigned binary draws more antivirus heuristics, so a false positive is likelier and the release checklist should include a scan.

One case has no workaround: **Windows 11 Smart App Control, and some managed-device policies, remove the *Run anyway* option entirely** rather than warning. On such a machine the installer simply cannot run. School-managed laptops are exactly where that applies, so `SH-022` says to use a different machine, and it is worth testing one managed device before the pilot rather than on the morning of it.

No macOS leg — the app ships for Windows only. `electron-updater` reads that same GitHub Releases feed, so the update channel needs no separate hosting. Release notes come from the tag.

### 7.6 Git and quality
- Trunk-based with short-lived branches; conventional commits; PR template with "pagination?", "indexes?", "audit log?", "tests?" checkboxes; two reviewers for `core/` and migrations; ADRs for decisions.

---

## 8. Delivery plan

**Spell Bee ships first, end to end, before Evaluation starts.** The task plan in `TASKS.xlsx` is the authority; this table is its summary.

| Phase | Weeks | Scope | Exit gate |
| --- | --- | --- | --- |
| 0 Foundation | 1–5 | Monorepo, GitHub CI/CD, GCP via Terraform, design system, FastAPI conventions, pagination, auth, SMTP mailer, roles and grants, audit, Cloud Tasks, presigned storage, users screen | An admin signs in on staging, creates a user, and every write lands in the audit log |
| 1 Spell Bee module (portal) | 6–7 | Words CRUD with the sync version sequence, Excel import/export with a row report, Cloud TTS audio, examiner users and devices, sync and session endpoints, sessions report | 500 words imported, each with British-English audio inside a minute |
| 2 Examiner app | 8–11 | Electron shell, email + OTP sign-in, delta sync and offline cache, exam engine, student stage, protected overlay, pre-flight check, summary upload, signed installer | A full offline exam runs on Windows from an installed build |
| 3 Spell Bee release | 12–14 | E2E tests, content-protection verification on Teams and Zoom, backup restore drill, security review, runbook and training, production release | **Spell Bee v1 live.** Five real sessions run by examiners; the overlay provably never appears in a share |
| 4 Evaluation foundation | 15–18 | Evaluations list/create, student master upload, folders and codes, barcode PDF, presigned intake, reconcile | A master uploads; labels print; scans reconcile |
| 5 Handwriting | 19–22 | Rubric versions, Gemini scorer, transcription + accuracy, scoring runs, human-check slice, marks with reasons, results + Excel | 500 booklets marked in staging |
| 6 Drawing | 23–24 | Drawing marked by the rubric in the one Gemini call that also flags, Doodles Derby standard papers, Compare view in Human check | A test folder of drawings is marked and cleared through Human check |
| 7 Reports | 25–26 | Merged report, top-N buckets, PDF, saved views, global search, audit screen, overview | Report equals folder exports row for row |
| 8 Evaluation pilot | 27–28 | Live evaluation per module, load test, golden sets, security sign-off | Acceptance criteria met |

Team: 2 backend, 2 frontend (one also owns Electron), 1 QA, part-time design and PM. 269 estimated days: Backend 130, Frontend 107, QA 21, PM 11.

**Known slack.** Phases 1–3 are a narrow slice — Spell Bee needs far more frontend than backend. From about week 8 the backend has spare capacity, and the cheapest way to compress the schedule is to start the Evaluation backend (PT-003, PT-008, PT-006) in parallel during the examiner-app phase. That is an option, not the plan; it only helps if it does not slow the Spell Bee release.

---

## 9. Acceptance criteria

### 9.1 Spell Bee v1 (end of phase 3 — the first production release)

- Words import from Excel with a report of added, updated and rejected rows, each rejection giving a reason.
- Every word has generated British-English audio within 1 minute of creation.
- An examiner signs in with an emailed OTP, with no SMS provider involved; an organiser can see and revoke their devices.
- The desktop app syncs deltas, shows the "new words" badge within 2 minutes of a portal change, and runs a complete exam with the network disconnected.
- **The examiner overlay is invisible in a shared screen on Windows, in both Teams and Zoom** — in the live share, the share preview, and a recording. On a machine below build 19041 the session refuses to start.
- Session results reach the portal exactly once, even when the upload is interrupted.
- The Windows installer is EV-signed, published to GitHub Releases, and auto-update works from the previous version.
- A Cloud SQL restore has been performed in a drill.

### 9.2 Full platform (end of phase 8)

- Every list endpoint paginated, filterable and sortable; no endpoint returns more than 200 rows.
- Sheets uploaded by presigned URL and matched by barcode or placed on the unidentified list; zero images proxied through the API.
- 100% of scored entries have a pinned model, rubric version and raw reply; none scored twice per version; rubric change after scoring shows the stale count and re-evaluates on request.
- Human check shows only the configured slice; changed marks carry a reason; bulk and accept-all actions are single audit entries.
- Merged report equals the union of folder results; ties share rank; exports carry applied filters.
- Everything in §9.1 still holds after the Evaluation work lands.
- p95 API latency ≤ 300 ms on list endpoints; search ≤ 500 ms across 100k students.
- Security checklist signed off; backups restored in a drill.
