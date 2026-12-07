"""Application settings, read once from the environment.

Every value the application needs comes from here, and nothing reads
`os.environ` directly. That is what makes `.env.example` an accurate contract
rather than a document that drifts: if a setting is not in this file, it does
not exist.

Validation happens at import, not at first use. A missing SECRET_KEY should
stop the container starting, not surface as a 500 during a live session.
"""

from __future__ import annotations

from decimal import Decimal
from functools import lru_cache
from typing import Literal
from urllib.parse import quote

from pydantic import (
    Field,
    PostgresDsn,
    TypeAdapter,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

Environment = Literal["local", "staging", "production"]

#: Validates an assembled Cloud SQL DSN the same way the field itself would.
_PG_DSN = TypeAdapter(PostgresDsn)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",  # .env carries frontend and tooling keys too
        case_sensitive=False,
    )

    environment: Environment = "local"
    debug: bool = False

    # --- error reporting (SH-005) -------------------------------------------
    #: Sentry's address for this project. Empty is off, and off is the
    #: default: see api/error_reporting.py for what is sent when it is on.
    #: On Cloud Run it comes from Secret Manager (es-<env>-sentry-dsn).
    sentry_dsn: str = ""
    #: The commit this image was built from, baked in by the deploy so an
    #: error report says which build it came from. Empty outside a deploy.
    app_release: str = ""

    # --- identity -------------------------------------------------------
    secret_key: str = Field(min_length=16)

    # --- database -------------------------------------------------------
    #: Set directly in development, where it points at docker-compose. On
    #: Cloud Run it is assembled from the four db_* values below instead, so
    #: it is optional here and `_require_a_database` enforces that one of the
    #: two arrived.
    database_url: PostgresDsn | None = None
    #: project:region:instance, as Cloud SQL names an instance. Cloud Run
    #: mounts that instance's socket at /cloudsql/<connection_name>.
    db_connection_name: str = ""
    #: Defaults match infra/terraform/env/data.tf, which creates both.
    db_user: str = "extraschool"
    db_name: str = "extraschool"
    #: A Secret Manager reference on Cloud Run, which is the point of
    #: assembling the URL here rather than passing a whole one: a DSN set as
    #: an environment variable would carry the password in the service
    #: definition, readable by anyone holding run.services.get.
    db_password: str = ""
    db_pool_size: int = Field(default=5, ge=1, le=20)
    db_max_overflow: int = Field(default=5, ge=0, le=20)
    # Cloud SQL micro allows few connections and Cloud Run can start many
    # instances. Small pools, and let requests queue rather than exhaust the
    # server's connection slots.
    db_pool_timeout: int = Field(default=10, ge=1)
    db_echo: bool = False

    # --- http -----------------------------------------------------------
    api_prefix: str = "/api"
    cors_origins: list[str] = Field(default_factory=list)

    # --- background work -------------------------------------------------
    task_queue_backend: Literal["inline", "cloudtasks"] = "inline"
    cloud_tasks_queue: str = ""
    cloud_tasks_location: str = "asia-south1"
    task_handler_base_url: str = ""
    #: The service account Cloud Tasks mints its OIDC token as, and therefore
    #: the only caller a job handler will accept. Terraform sets it from
    #: google_service_account.tasks; empty means no caller is accepted, which
    #: is the right default for a misconfigured deploy.
    cloud_tasks_service_account: str = ""
    #: How long Cloud Tasks waits for a handler before counting the delivery
    #: as failed and retrying. Matches the Cloud Run request timeout
    #: (runtime.tf), so neither cuts a job off before the other.
    task_dispatch_deadline_s: int = Field(default=900, ge=15, le=1800)
    #: How long a delivery's claim on its key holds. A claim still `running`
    #: after this is taken to belong to a delivery that died -- the request
    #: timed out, the instance went away -- and the next delivery takes it
    #: over. Must be longer than both timeouts above, or a slow job that is
    #: still alive would have its work started a second time.
    task_claim_lease_s: int = Field(default=960, ge=60)

    # --- scoring ----------------------------------------------------------
    #: Which scorer marks the sheets (PT-019). "fake" gives repeatable
    #: made-up marks and costs nothing; "gemini" is the real model on Vertex
    #: AI (PT-020), called as the service account -- no API key.
    scorer: Literal["fake", "gemini"] = "fake"
    #: The exact Gemini model id, e.g. "gemini-3-flash". No default on
    #: purpose: models are retired on Google's schedule, and a name baked in
    #: here would one day point at nothing. Required when `scorer` is gemini.
    gemini_model: str = ""
    #: The Vertex AI region the model is called in. "global" uses Google's
    #: global endpoint, which serves the newest models first.
    vertex_location: str = "asia-south1"
    #: What the model charges, in US dollars per million tokens, from the
    #: Vertex AI price sheet for `gemini_model`. Used to count what each
    #: sheet actually cost from the tokens the reply reports.
    gemini_price_input_per_m: Decimal = Field(default=Decimal("0"), ge=0)
    gemini_price_output_per_m: Decimal = Field(default=Decimal("0"), ge=0)
    #: How much the model reasons before it answers. Its thinking is billed
    #: as output -- the dearest tokens -- and with it on, a drawing cost
    #: about twice as much to mark. "off" is as little as the model allows
    #: (no thinking on Gemini 2.5; the minimal level on Gemini 3);
    #: "default" leaves it to the model.
    gemini_thinking: Literal["off", "low", "medium", "high", "default"] = "off"
    #: The longest side a page is shrunk to before it is sent. Smaller is
    #: cheaper (image tokens grow with size) and still legible for a drawing.
    scoring_image_px: int = Field(default=1024, ge=384, le=3072)
    #: Sheets sent to the model at once within a chunk. The database work
    #: stays one at a time; only the waiting on the model overlaps.
    scoring_concurrency: int = Field(default=5, ge=1, le=20)
    #: Submissions one `score_run` task marks before handing on to the next.
    #: Small enough that a stop takes effect within a chunk's worth of
    #: sheets, and that one task stays well inside Cloud Tasks' deadline.
    scoring_chunk: int = Field(default=10, ge=1, le=100)
    #: A run stops itself once it has spent this much, in US dollars. A
    #: safety net, not a quote: the quote is the estimate shown before the
    #: run starts.
    scoring_run_cap_usd: Decimal = Field(default=Decimal("50"), ge=0)
    #: Rupees to the US dollar. The model is priced in dollars; the screens
    #: show the quote and the spend in rupees at this rate.
    inr_per_usd: Decimal = Field(default=Decimal("88"), gt=0)
    #: How long one call to Gemini may take before it is abandoned and
    #: retried. With two retries and their waits, one sheet's worst case is
    #: about 3 x this + 8 s, and a chunk's is that times
    #: ceil(scoring_chunk / scoring_concurrency) -- which has to stay inside
    #: task_dispatch_deadline_s.
    gemini_timeout_s: float = Field(default=60.0, ge=10, le=300)
    #: A run that is still `running` but has not marked a sheet for this
    #: long is shown as stalled, with the way out (Stop, then Evaluate).
    scoring_stall_s: int = Field(default=900, ge=60)

    # --- google cloud -----------------------------------------------------
    google_cloud_project: str = ""
    gcs_bucket: str = ""
    #: Where word recordings live, served without a signature.
    #:
    #: A bucket of its own, and public to read. Every other object in
    #: `gcs_bucket` is a photograph of a child's work behind a presigned URL,
    #: and that bucket keeps `public_access_prevention = enforced`; this one
    #: holds nothing but synthetic speech that is identical on every laptop.
    #:
    #: It exists because signing was the cost. Each URL is signed by its own
    #: round trip to IAM -- this project holds no private key -- and a full
    #: list is 12,485 of them, about twenty minutes before a laptop has
    #: downloaded anything. A public object needs no signature at all.
    #:
    #: Empty means "not provisioned yet", and the sync falls back to signing
    #: against `gcs_bucket`. That is what makes the rollout safe in either
    #: order: the code may ship before the bucket exists, and does.
    gcs_words_bucket: str = ""

    # --- the second voice -------------------------------------------------
    #: The examiner app offers two voices and the student hears one of them.
    #: British is Piper on the laptop; this is the other. Piper has no Indian
    #: English voice at all, which is why this exists.
    tts_voice: str = "en-IN-Neural2-A"
    tts_language: str = "en-IN"
    #: The identity a signed URL is signed as (SH-017). Not a key: the
    #: account signs blobs as itself through the IAM Credentials API, which
    #: is what makes "no service-account keys" possible (ADR 0004, and the
    #: grant in infra/terraform/env/main.tf). Terraform sets this to the
    #: Cloud Run runtime account; locally it is whichever account the
    #: developer has been given serviceAccountTokenCreator on.
    gcs_signer_service_account: str = ""
    #: Short, because a presigned PUT is a write capability for anyone
    #: holding the URL. Five minutes is long enough to start an upload from
    #: a school's connection and short enough that a URL in a browser
    #: history or a proxy log is worthless by the time anyone reads it.
    signed_url_upload_ttl_seconds: int = Field(default=300, ge=60, le=3600)
    #: Longer, because a page of answer sheets renders dozens of these at
    #: once and a reviewer may sit on that page. Still minutes, not hours:
    #: these are photographs of children's work.
    signed_url_download_ttl_seconds: int = Field(default=900, ge=60, le=3600)

    # --- auth -------------------------------------------------------------
    session_cookie_name: str = "es_session"
    csrf_cookie_name: str = "es_csrf"
    session_idle_seconds: int = Field(default=43_200, ge=60)  # 12 hours
    session_absolute_seconds: int = Field(default=604_800, ge=300)  # 7 days
    password_reset_ttl_seconds: int = Field(default=1_800, ge=60)  # 30 minutes

    # --- examiner sign-in (PT-041) --------------------------------------
    #: Short, because it is revoked by being deleted rather than by
    #: expiring, and the desktop app refreshes silently. Settable so the
    #: contract conformance test can watch one expire without waiting a
    #: quarter of an hour.
    examiner_access_ttl_seconds: int = Field(default=900, ge=1)
    #: A season. An examiner who ran a contest in July should not have to
    #: find the sign-in email again in September.
    examiner_refresh_ttl_days: int = Field(default=30, ge=1, le=365)
    #: Anybody who can receive mail at an address may become an examiner by
    #: asking for a code (ADR 0009). This reverses the original "an organiser
    #: creates every account" rule, so it is a switch rather than a constant:
    #: turning it off restores that rule without touching a router, and is
    #: the first thing to try if the word list leaks or the mailbox's daily
    #: send cap starts being reached.
    examiner_self_signup: bool = Field(default=True)
    # Enforced in the application, not at the edge. Dropping the load balancer
    # (ADR 0008) dropped Cloud Armor with it, so there is nothing in front of
    # Cloud Run to count requests.
    login_rate_ip_per_minute: int = Field(default=5, ge=1)
    login_rate_account_per_hour: int = Field(default=10, ge=1)
    # Where the password-reset link points. Not derived from the request: the
    # Host header is attacker-controlled, and a reset link is exactly what you
    # do not want pointed at someone else's domain.
    portal_base_url: str = "http://127.0.0.1:5173"
    min_password_length: int = Field(default=12, ge=8)

    # --- email ------------------------------------------------------------
    smtp_backend: Literal["sink", "smtp"] = "sink"
    smtp_from: str = "ExtraSchool <no-reply@extraschool.example>"
    mail_sink_dir: str = "mail-sink"
    smtp_host: str = ""
    #: 587 (STARTTLS) or 465 (implicit TLS). Never 25: Cloud Run blocks
    #: outbound port 25 entirely, so a mailer configured for it does not fail
    #: slowly -- it hangs until the connection times out, on every send.
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_user: str = ""
    #: From Secret Manager in a deployed environment, and never in the repo.
    smtp_password: str = ""
    #: A send that cannot complete in this many seconds is abandoned and
    #: retried by the queue. Short on purpose: a Cloud Run request holding a
    #: socket open to a slow mail host is a request billed for waiting.
    smtp_timeout_seconds: int = Field(default=15, ge=1, le=120)
    #: One message a minute to any one address, matching the OTP rule in
    #: DEVELOPMENT.md 3.8. A backstop beneath each feature's own throttle.
    email_rate_per_address_seconds: int = Field(default=60, ge=0)

    @field_validator("session_absolute_seconds")
    @classmethod
    def _absolute_outlasts_idle(cls, v: int, info: ValidationInfo) -> int:
        idle = info.data.get("session_idle_seconds")
        if idle is not None and v < idle:
            raise ValueError(
                "SESSION_ABSOLUTE_SECONDS must be at least SESSION_IDLE_SECONDS; "
                "otherwise the absolute cap expires first and the idle window never applies."
            )
        return v

    @field_validator("smtp_port")
    @classmethod
    def _refuse_port_25(cls, v: int) -> int:
        if v == 25:
            raise ValueError(
                "SMTP_PORT=25 cannot work: Cloud Run blocks outbound port 25. "
                "Use 587 (STARTTLS) or 465 (implicit TLS)."
            )
        return v

    @field_validator("secret_key")
    @classmethod
    def _reject_placeholder(cls, v: str) -> str:
        if v.startswith("change-me"):
            raise ValueError(
                "SECRET_KEY is still the placeholder from .env.example. "
                "Generate one: python -c 'import secrets; print(secrets.token_urlsafe(48))'"
            )
        return v

    @model_validator(mode="after")
    def _require_a_database(self) -> Settings:
        """One of the two ways of naming a database has to have been used.

        Refusing at import is the whole point: a container that starts
        without a database and discovers it on the first request fails during
        a session rather than during a deploy.
        """
        if self.database_url is not None:
            return self
        if not self.db_connection_name:
            raise ValueError(
                "No database configured. Set DATABASE_URL, or set "
                "DB_CONNECTION_NAME (with DB_USER, DB_NAME and DB_PASSWORD) "
                "to reach Cloud SQL over its socket."
            )
        self.database_url = _PG_DSN.validate_python(self.cloud_sql_url)
        return self

    @model_validator(mode="after")
    def _gemini_needs_a_model(self) -> Settings:
        """Refused at start-up, so a deploy fails rather than every sheet."""
        if self.scorer == "gemini":
            if not self.gemini_model:
                raise ValueError(
                    "SCORER is gemini but GEMINI_MODEL is empty. Set it to the exact "
                    "model id from the Vertex AI model list, e.g. a current Flash model."
                )
            if not self.google_cloud_project:
                raise ValueError("SCORER is gemini but GOOGLE_CLOUD_PROJECT is empty.")
        return self

    @model_validator(mode="after")
    def _a_job_fits_its_deadline(self) -> Settings:
        """The timeouts nest, or a slow chunk is cut off and run twice."""
        if self.task_claim_lease_s <= self.task_dispatch_deadline_s:
            raise ValueError(
                "TASK_CLAIM_LEASE_S must be longer than TASK_DISPATCH_DEADLINE_S, or a "
                "job that is still running has its claim taken over."
            )
        waves = -(-self.scoring_chunk // self.scoring_concurrency)
        worst = waves * self.gemini_timeout_s * 3 + waves * 8
        if worst > self.task_dispatch_deadline_s:
            raise ValueError(
                f"A scoring chunk can take {worst:.0f} s at worst (GEMINI_TIMEOUT_S x 3 "
                f"attempts x {waves} rounds), longer than TASK_DISPATCH_DEADLINE_S. "
                "Lower the timeout or the chunk, or raise the deadline."
            )
        return self

    @property
    def cloud_sql_url(self) -> str:
        """A DSN for the Unix socket Cloud Run mounts for the instance.

        `localhost` is a placeholder rather than a destination, and both
        halves of that are load-bearing. PostgresDsn rejects a URL with an
        empty host, so something has to occupy that position; SQLAlchemy then
        discards it in favour of the `host` query parameter, which libpq
        reads as a socket directory because it begins with a slash.

        The obvious alternative -- putting the socket path in the host
        position, percent-encoded -- is a trap. It passes validation and then
        fails to connect, because SQLAlchemy hands the host to psycopg still
        encoded, and libpq goes looking for a machine named
        `%2Fcloudsql%2F...`. Verified both ways before choosing this one.
        """
        # The generated password is alphanumeric (random_password has
        # special = false), so this quotes nothing today. It is here so that
        # a hand-set password with an @ or a / in it cannot silently produce
        # a URL that parses as something else entirely.
        password = quote(self.db_password, safe="")
        return (
            f"postgresql://{self.db_user}:{password}@localhost"
            f"/{self.db_name}?host=/cloudsql/{self.db_connection_name}"
        )

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def cookie_secure(self) -> bool:
        """Secure cookies everywhere but local, where there is no TLS.

        Hard-coding True would make local sign-in silently fail: the browser
        accepts the Set-Cookie and then never sends it back over http.
        """
        return self.environment != "local"

    @property
    def sqlalchemy_url(self) -> str:
        """SQLAlchemy wants the driver in the scheme; psycopg does not."""
        if self.database_url is None:  # pragma: no cover - the validator refuses this
            raise RuntimeError("database_url is unset; _require_a_database should have refused.")
        url = str(self.database_url)
        if url.startswith("postgresql://"):
            return url.replace("postgresql://", "postgresql+psycopg://", 1)
        return url


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Cached so the environment is read once per process.

    Tests override this through FastAPI's dependency_overrides rather than by
    mutating the environment, which keeps them order-independent.
    """
    return Settings()  # type: ignore[call-arg]  # values come from the environment
