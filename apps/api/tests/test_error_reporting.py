"""Error reporting to Sentry (SH-005): when it starts, and what it may send.

Nothing here talks to Sentry. A recording transport stands in for the
network, so the assertions are about the exact event that would have left.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any, ClassVar

import pytest
import sentry_sdk
import structlog
from sentry_sdk.transport import Transport

from extraschool_api.api import error_reporting
from extraschool_api.api.middleware import configure_logging
from extraschool_api.settings import Settings

DSN = "https://public@o1.ingest.sentry.io/1"
#: Kept out of the failing frame's own lines: Sentry sends a few lines of
#: source around each frame, and the API's source names nobody.
NAME = "Asha K"
ROOT = Path(__file__).resolve().parents[3]

#: What SQLAlchemy and Postgres put in the message of a failed INSERT: the
#: row in DETAIL, the statement, the parameters. A child's name and an
#: address, in a message that would otherwise travel as it is.
LEAKY = (
    '(psycopg.errors.UniqueViolation) duplicate key value violates unique constraint "uq_student"\n'
    "DETAIL:  Key (email)=(asha.k@school.in) already exists.\n"
    "[SQL: INSERT INTO students (name, email) VALUES (%(name)s, %(email)s)]\n"
    "[parameters: {'name': 'Asha K', 'email': 'asha.k@school.in'}]\n"
    "(Background on this error at: https://sqlalche.me/e/20/gkpj)"
)


class Recording(Transport):
    sent: ClassVar[list[dict[str, Any]]] = []

    def capture_envelope(self, envelope: Any) -> None:
        event = envelope.get_event()
        if event is not None:
            Recording.sent.append(event)


@pytest.fixture
def reporting(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> Iterator[list[dict]]:
    """Sentry started as the API starts it, sending into a list."""
    Recording.sent = []
    real = sentry_sdk.init
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: real(**kw, transport=Recording))
    configure_logging()
    on = settings.model_copy(update={"sentry_dsn": DSN, "app_release": "abc1234"})
    assert error_reporting.start(on) is True
    try:
        yield Recording.sent
    finally:
        sentry_sdk.get_client().close()
        real()  # an inactive client: off again for every other test
        structlog.contextvars.clear_contextvars()


class TestStarting:
    def test_no_dsn_is_off(self, settings: Settings) -> None:
        assert error_reporting.start(settings.model_copy(update={"sentry_dsn": ""})) is False
        assert not sentry_sdk.is_initialized()

    def test_a_placeholder_in_the_secret_is_off_not_a_crash(self, settings: Settings) -> None:
        off = settings.model_copy(update={"sentry_dsn": "unset"})
        assert error_reporting.start(off) is False
        assert not sentry_sdk.is_initialized()


class TestWhatIsSent:
    def test_an_error_logged_with_its_traceback_is_reported(self, reporting: list[dict]) -> None:
        structlog.contextvars.bind_contextvars(
            request_id="req-1", method="POST", path="/api/students"
        )
        try:
            raise RuntimeError(LEAKY)
        except RuntimeError:
            structlog.get_logger().exception("request_failed", duration_ms=3.2)

        [event] = reporting
        assert event["release"] == "abc1234"
        assert event["environment"] == "local"
        assert event["tags"] == {
            "request_id": "req-1",
            "method": "POST",
            "path": "/api/students",
            "event": "request_failed",
        }
        [value] = event["exception"]["values"]
        assert value["type"] == "RuntimeError"
        assert value["value"] == (
            "(psycopg.errors.UniqueViolation) duplicate key value violates unique "
            'constraint "uq_student"'
        )

    def test_nothing_that_names_a_person_leaves(self, reporting: list[dict]) -> None:
        student = NAME  # a local in the failing frame
        try:
            raise RuntimeError(LEAKY)
        except RuntimeError:
            structlog.get_logger().exception("request_failed", student=student)

        [event] = reporting
        sent = repr(event)
        for secret in ("Asha", "asha.k@school.in", "DETAIL", "INSERT"):
            assert secret not in sent
        for absent in ("user", "request", "breadcrumbs"):
            assert absent not in event
        frames = event["exception"]["values"][0]["stacktrace"]["frames"]
        assert all("vars" not in frame for frame in frames)

    def test_errors_without_a_traceback_and_warnings_stay_in_the_log(
        self, reporting: list[dict]
    ) -> None:
        log = structlog.get_logger()
        log.error("entry_score_failed", error="TimeoutError()")
        log.warning("gemini_retry", attempt=2)
        try:
            raise ValueError("handled")
        except ValueError:
            log.warning("handled_it", exc_info=True)

        assert reporting == []


class TestCleaning:
    def test_addresses_go_whatever_the_message(self) -> None:
        assert error_reporting.clean("550 rejected <ravi@example.co.in>") == (
            "550 rejected <[email]>"
        )

    def test_a_long_message_is_cut(self) -> None:
        assert len(error_reporting.clean("x" * 5000)) == 500


def test_the_alert_counts_the_events_the_api_logs() -> None:
    """The OTP-mail alert is a log-based metric on these names (SH-005).

    Renaming the log event in mail_queue.py silences the alert with nothing
    failing anywhere. This pins the two sides together.
    """
    monitoring = (ROOT / "infra/terraform/env/monitoring.tf").read_text(encoding="utf-8")
    mail = (ROOT / "apps/api/src/extraschool_api/services/mail_queue.py").read_text(
        encoding="utf-8"
    )
    for event in ("email_send_failed", "email_template_failed"):
        assert f'"{event}"' in monitoring
        assert f'"{event}"' in mail
