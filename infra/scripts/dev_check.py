#!/usr/bin/env python3
"""Verify the local development stack before you waste an hour on it.

Checks the half that runs in a container (Postgres) properly, and
reports whether the Google Cloud half is configured without calling it —
that wiring arrives in SH-004.

    make dev-check
"""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parents[2]

GREEN, RED, YELLOW, DIM, RESET = "\033[32m", "\033[31m", "\033[33m", "\033[2m", "\033[0m"
OK, FAIL, WARN = f"{GREEN}ok{RESET}", f"{RED}FAIL{RESET}", f"{YELLOW}--{RESET}"

REQUIRED_EXTENSIONS = ("pg_trgm", "btree_gin", "uuid-ossp")


class Result:
    def __init__(self) -> None:
        self.failed = 0
        self.warned = 0

    def ok(self, label: str, detail: str = "") -> None:
        print(f"  [{OK}]   {label}{f'  {DIM}{detail}{RESET}' if detail else ''}")

    def fail(self, label: str, detail: str, fix: str = "") -> None:
        self.failed += 1
        print(f"  [{FAIL}] {label}  {DIM}{detail}{RESET}")
        if fix:
            print(f"         {DIM}fix: {fix}{RESET}")

    def warn(self, label: str, detail: str) -> None:
        self.warned += 1
        print(f"  [{WARN}]   {label}  {DIM}{detail}{RESET}")


def load_env() -> dict[str, str]:
    """Read .env without requiring it to be loaded into the process."""
    env: dict[str, str] = {}
    path = REPO_ROOT / ".env"
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            env[key.strip()] = value.strip().strip('"').strip("'")
    env.update(os.environ)
    return env


def check_env_file(r: Result) -> dict[str, str]:
    print("\nConfiguration")
    if not (REPO_ROOT / ".env").exists():
        r.fail(".env", "not found", "cp .env.example .env")
        return load_env()
    env = load_env()
    r.ok(".env", f"{len(env)} values visible")

    secret = env.get("SECRET_KEY", "")
    if not secret or secret.startswith("change-me"):
        r.warn("SECRET_KEY", "still the placeholder from .env.example")
    else:
        r.ok("SECRET_KEY", "set")
    return env


def check_postgres(r: Result, env: dict[str, str]) -> None:
    print("\nPostgres")
    try:
        import psycopg
    except ImportError:
        r.fail("driver", "psycopg not installed", "uv sync")
        return

    url = env.get("DATABASE_URL", "")
    if not url:
        r.fail("DATABASE_URL", "not set", "copy it from .env.example")
        return

    # psycopg wants a libpq URL; SQLAlchemy's +psycopg suffix is not one.
    dsn = url.replace("postgresql+psycopg://", "postgresql://", 1)

    # The containers bind 127.0.0.1 only, and on Windows `localhost` resolves
    # to ::1 first. A driver without a connect timeout then waits on IPv6
    # indefinitely. This check passes anyway -- it sets connect_timeout -- so
    # without saying so here, the stack looks healthy while Alembic and the
    # app hang with no error at all.
    if "@localhost" in dsn:
        r.warn(
            "host",
            "DATABASE_URL uses localhost; use 127.0.0.1 or tools without a "
            "connect timeout will hang on IPv6",
        )

    try:
        with psycopg.connect(dsn, connect_timeout=5) as conn:
            version = conn.execute("SHOW server_version").fetchone()
            raw = str(version[0]) if version else "?"
            major = int(raw.split(".")[0]) if version else 0
            # Identity, not just reachability. Another project's Postgres
            # answering on this port is worse than nothing answering: the
            # queries succeed against the wrong data.
            if major != 16:
                r.fail(
                    "server version",
                    f"{raw}, expected 16 — something else is on this port",
                    "docker ps  (check for another project's postgres)",
                )
            else:
                r.ok("connection", f"server {raw}")

            dbname = conn.execute("SELECT current_database()").fetchone()
            expected_db = urlparse(dsn).path.lstrip("/")
            if dbname and dbname[0] != expected_db:
                r.fail("database", f"connected to {dbname[0]}, expected {expected_db}", "")
            else:
                r.ok("database", expected_db)

            rows = conn.execute(
                "SELECT extname FROM pg_extension WHERE extname = ANY(%s)",
                (list(REQUIRED_EXTENSIONS),),
            ).fetchall()
            found = {row[0] for row in rows}
            missing = [e for e in REQUIRED_EXTENSIONS if e not in found]
            if missing:
                r.fail(
                    "extensions",
                    f"missing {', '.join(missing)}",
                    "make reset  (init scripts only run on an empty data directory)",
                )
            else:
                r.ok("extensions", ", ".join(REQUIRED_EXTENSIONS))
    except Exception as exc:
        host = urlparse(dsn).hostname or "?"
        r.fail("connection", f"{type(exc).__name__}: {exc}".strip()[:90], f"make up  (host {host})")
        return

    test_url = env.get("TEST_DATABASE_URL", "")
    if not test_url:
        r.warn("test database", "TEST_DATABASE_URL not set")
        return
    try:
        with psycopg.connect(
            test_url.replace("postgresql+psycopg://", "postgresql://", 1), connect_timeout=5
        ):
            r.ok("test database", "reachable")
    except Exception as exc:
        r.fail("test database", f"{type(exc).__name__}"[:60], "make reset")


def check_task_queue(r: Result, env: dict[str, str]) -> None:
    """There is no broker to reach — only a setting that must be sane.

    Production uses Cloud Tasks (ADR 0007), which has no emulator, so locally
    the TaskQueue port runs handlers inline. The failure this guards against is
    a developer pointing their machine at a real queue by accident.
    """
    print("\nTask queue")
    backend = env.get("TASK_QUEUE_BACKEND", "inline")
    if backend == "inline":
        r.ok("backend", "inline — handlers run in-process, synchronously")
        return
    if backend != "cloudtasks":
        r.fail("backend", f"unknown backend {backend!r}", "use inline or cloudtasks")
        return
    if not env.get("TASK_HANDLER_BASE_URL"):
        r.fail(
            "handler URL",
            "TASK_HANDLER_BASE_URL is empty, so enqueued jobs have nowhere to go",
            "set it to the Cloud Run URL, or use TASK_QUEUE_BACKEND=inline",
        )
    else:
        queue = env.get("CLOUD_TASKS_QUEUE", "?")
        r.warn("backend", f"cloudtasks -> {queue} — this enqueues real jobs")


def check_google_cloud(r: Result, env: dict[str, str]) -> None:
    """Report configuration only — this check never calls Google.

    Terraform (SH-004) creates the project resources; this only confirms the
    developer is pointed at them.
    """
    print(f"\nGoogle Cloud {DIM}(configuration only — wiring is SH-004){RESET}")

    project = env.get("GOOGLE_CLOUD_PROJECT", "")
    creds = env.get("GOOGLE_APPLICATION_CREDENTIALS", "")
    bucket = env.get("GCS_BUCKET", "")

    if not project:
        r.warn("project", "GOOGLE_CLOUD_PROJECT not set")
    else:
        r.ok("project", project)

    if not creds:
        r.warn(
            "credentials",
            "not set — run: gcloud auth application-default login",
        )
    elif not Path(creds).expanduser().exists():
        r.fail("credentials", f"file not found: {creds}", "point it at the dev service-account key")
    elif Path(creds).expanduser().resolve().is_relative_to(REPO_ROOT):
        r.fail(
            "credentials",
            "key file is INSIDE the repository",
            "move it to ~/.config/gcloud — a key in the tree will eventually be committed",
        )
    else:
        r.ok("credentials", "present and outside the repo")

    r.ok("bucket", bucket) if bucket else r.warn("bucket", "GCS_BUCKET not set")

    scorer = env.get("SCORER_PROVIDER", "fake")
    if scorer == "fake":
        r.ok("scorer", "fake — deterministic and free")
    else:
        r.warn("scorer", f"{scorer} — this one costs money per image")


def check_smtp(r: Result, env: dict[str, str]) -> None:
    print("\nEmail")
    backend = env.get("SMTP_BACKEND", "sink")
    if backend == "sink":
        r.ok("backend", f"sink — mail written to {env.get('MAIL_SINK_DIR', 'mail-sink')}/")
    else:
        host = env.get("SMTP_HOST", "")
        port = env.get("SMTP_PORT", "")
        if port == "25":
            r.fail("port", "25 is blocked outbound on Cloud Run", "use 587 with STARTTLS")
        elif not env.get("SMTP_USER") or not env.get("SMTP_PASSWORD"):
            r.fail("credentials", "SMTP_USER or SMTP_PASSWORD empty", "")
        else:
            r.warn("backend", f"{backend} via {host}:{port} — this sends real email")


def main() -> int:
    checks: tuple[Callable[[Result, dict[str, str]], None], ...] = (
        check_postgres,
        check_task_queue,
        check_google_cloud,
        check_smtp,
    )
    r = Result()
    print(f"{DIM}ExtraSchool — local development stack{RESET}")
    env = check_env_file(r)
    for check in checks:
        check(r, env)

    print()
    if r.failed:
        warned = f", {r.warned} warning(s)" if r.warned else ""
        print(f"{RED}{r.failed} check(s) failed{RESET}{warned}")
        return 1
    if r.warned:
        print(f"{YELLOW}All checks passed, {r.warned} warning(s){RESET}")
        return 0
    print(f"{GREEN}All checks passed{RESET}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
