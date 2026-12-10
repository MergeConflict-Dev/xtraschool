"""Request id and structured access logging.

One request id follows a request through the API, into a Cloud Task, and into
whatever handler picks it up. It appears in every log line, in the
`X-Request-Id` response header and in the body of every error. That is the
difference between "it failed this morning" and finding the exact line.

Logs go to stdout as JSON because Cloud Logging parses stdout JSON into
structured fields with no agent. `severity` rather than `level` is deliberate:
Cloud Logging reads that key specifically, and without it every line is INFO,
including the errors.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import Awaitable, Callable

import structlog
from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware

from extraschool_api.api.error_reporting import report_logged_errors

REQUEST_ID_HEADER = "X-Request-Id"

log = structlog.get_logger()


def configure_logging(*, debug: bool = False) -> None:
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            structlog.processors.StackInfoRenderer(),
            # Before format_exc_info, which turns the exception into text.
            # A no-op unless Sentry was started (SH-005).
            report_logged_errors,
            structlog.processors.format_exc_info,
            _cloud_logging_severity,
            structlog.dev.ConsoleRenderer() if debug else structlog.processors.JSONRenderer(),
        ],
        cache_logger_on_first_use=True,
    )


def _cloud_logging_severity(_logger: object, _name: str, event: dict) -> dict:
    """Cloud Logging reads `severity`; structlog writes `level`."""
    if "level" in event:
        event["severity"] = event["level"].upper()
    return event


class RequestContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        # Honour an inbound id so a Cloud Task, or the portal, can tie its
        # work to the request that caused it. Generate one otherwise.
        request_id = request.headers.get(REQUEST_ID_HEADER) or uuid.uuid4().hex
        request.state.request_id = request_id

        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(
            request_id=request_id,
            method=request.method,
            path=request.url.path,
        )

        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            # Logged here with the full traceback; the error handler returns
            # a response that deliberately says nothing about it.
            log.exception(
                "request_failed", duration_ms=round((time.perf_counter() - started) * 1000, 2)
            )
            raise

        duration_ms = round((time.perf_counter() - started) * 1000, 2)
        response.headers[REQUEST_ID_HEADER] = request_id

        # Health checks run every few seconds and would otherwise be most of
        # the log volume, which is billed by the GiB.
        if request.url.path not in ("/health", "/ready"):
            log.info("request", status=response.status_code, duration_ms=duration_ms)
        return response
