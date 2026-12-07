"""Error reporting to Sentry (SH-005), off unless a DSN is set.

`SENTRY_DSN` is the whole switch, as `EXAMINER_SENTRY_DSN` is in the examiner
app. With no DSN nothing is initialised and nothing leaves the building; the
log in Cloud Logging stays the only record, which is how it has always been.

**One way in.** Sentry's automatic integrations are off. What reaches Sentry
is exactly what this API already logs as an error *with a traceback* --
`log.exception(...)`, or `log.error(..., exc_info=...)` -- forwarded by the
structlog processor below. That covers every unhandled request error and
every Cloud Task that fails (both are logged as `request_failed` by the
request middleware), and anything a handler chose to log with its stack. It
also means there is one place to read to know what can be sent.

**What is not sent.** The users of this system are teachers and examiners,
and the data is about children; Sentry is outside India (see the README).

- no request at all: no headers, cookies, query string or body. The path and
  the request id go as tags, which is enough to find the full log line.
- no user, no local variables in stack frames, no breadcrumbs. Breadcrumbs
  would carry outgoing URLs, and a signed storage URL is a key to a child's
  scanned sheet for as long as it lives.
- exception text scrubbed: SQLAlchemy puts the statement and its parameters
  in the message (a student's name, for an INSERT), Postgres adds a DETAIL
  line quoting the row, and an SMTP error quotes the address it refused.
"""

from __future__ import annotations

import re
import sys
from types import TracebackType
from typing import Any

import sentry_sdk
import structlog
from sentry_sdk.integrations.logging import LoggingIntegration

from extraschool_api.settings import Settings

log = structlog.get_logger()

#: Log fields that become Sentry tags: enough to find the request in Cloud
#: Logging, nothing a person could be identified by.
_TAGS = ("request_id", "method", "path", "event")

_DETAIL = re.compile(r"^\s*DETAIL:.*$", re.MULTILINE)
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")

#: Long enough for any message worth reading; short enough that a reply body
#: pasted into an exception does not travel whole.
_MAX_TEXT = 500

ExcInfo = tuple[type[BaseException], BaseException, TracebackType | None]


def start(settings: Settings) -> bool:
    """Starts reporting if a DSN is set. Returns whether it did."""
    dsn = settings.sentry_dsn.strip()
    if not dsn:
        return False
    if not dsn.startswith("https://"):
        # The secret exists in every environment from the start (Terraform
        # creates the container), so it may hold a placeholder. Not a reason
        # to stop the API starting.
        log.warning("sentry_dsn_ignored", reason="not an https:// DSN")
        return False

    sentry_sdk.init(
        dsn=dsn,
        release=settings.app_release or None,
        environment=settings.environment,
        server_name="api",
        # Only what the processor below hands over; see the module note.
        auto_enabling_integrations=False,
        disabled_integrations=[LoggingIntegration()],
        max_breadcrumbs=0,
        # Errors only. Tracing would be cost, and a second way out.
        traces_sample_rate=None,
        # Every category, by name, so an SDK upgrade that adds one, or flips
        # a default, cannot quietly turn it on here.
        data_collection={
            "user_info": False,
            "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "off"}},
            "http_bodies": [],
            "url_query_params": {"mode": "off"},
            "graphql": {"document": False, "variables": False},
            "gen_ai": {"inputs": False, "outputs": False},
            "mcp": {"inputs": False, "outputs": False},
            "database_query_data": False,
            "queues": False,
            "stack_frame_variables": False,
        },
        before_send=scrub,
    )
    log.info("sentry_started", release=settings.app_release or None)
    return True


def report_logged_errors(_logger: object, _name: str, event: dict[str, Any]) -> dict[str, Any]:
    """structlog processor: an error logged with a traceback goes to Sentry too.

    Runs before `format_exc_info`, which turns the exception into text.
    Changes nothing in the log line itself.
    """
    if event.get("level") not in ("error", "critical") or not sentry_sdk.is_initialized():
        return event
    exc_info = _exc_info(event.get("exc_info"))
    if exc_info is None:
        return event
    with sentry_sdk.new_scope() as scope:
        for key in _TAGS:
            if key in event:
                scope.set_tag(key, str(event[key]))
        sentry_sdk.capture_exception(exc_info)
    return event


def _exc_info(value: object) -> ExcInfo | None:
    if value is True:
        found = sys.exc_info()
        return found if found[1] is not None else None  # type: ignore[return-value]
    if isinstance(value, BaseException):
        return (type(value), value, value.__traceback__)
    if isinstance(value, tuple) and len(value) == 3 and isinstance(value[1], BaseException):
        return value  # type: ignore[return-value]
    return None


def scrub(event: dict[str, Any], _hint: dict[str, Any] | None = None) -> dict[str, Any]:
    """Takes out of an event anything that could name a person."""
    event.pop("user", None)
    event.pop("request", None)
    event.pop("breadcrumbs", None)

    for value in (event.get("exception") or {}).get("values") or []:
        if isinstance(value.get("value"), str):
            value["value"] = clean(value["value"])
        # The SDK is told not to collect these; removed again regardless.
        for frame in (value.get("stacktrace") or {}).get("frames") or []:
            frame.pop("vars", None)

    entry = event.get("logentry")
    if isinstance(entry, dict):
        for key in ("message", "formatted"):
            if isinstance(entry.get(key), str):
                entry[key] = clean(entry[key])
        entry.pop("params", None)
    if isinstance(event.get("message"), str):
        event["message"] = clean(event["message"])

    extra = event.get("extra")
    if isinstance(extra, dict):
        for key, item in list(extra.items()):
            if isinstance(item, str):
                extra[key] = clean(item)
    return event


def clean(text: str) -> str:
    """An exception message without SQL, parameters, row details or addresses."""
    # SQLAlchemy always ends its message with the statement, the parameters
    # and a link, in that order: everything from the statement on goes.
    # Bracket-matching it instead would trip on the first list parameter.
    text = text.split("[SQL:", 1)[0]
    text = _DETAIL.sub("", text)
    text = _EMAIL.sub("[email]", text)
    text = "\n".join(line.rstrip() for line in text.splitlines() if line.strip())
    return text[:_MAX_TEXT]


__all__ = ["clean", "report_logged_errors", "scrub", "start"]
