"""RFC 7807 problem details, with a stable machine-readable `code`.

Two audiences, and they want different things:

* The TypeScript client switches on `code`. It is part of the API contract —
  renaming one is a breaking change, the same as renaming a field.
* A person reads `detail`. It says what went wrong and what to do about it,
  in the plain words DESIGN.md section 1 asks for. "Same sheet scanned twice",
  not "barcode collision".

`title` is fixed per status and carries no information; do not put anything
there that a client might need.
"""

from __future__ import annotations

from enum import StrEnum
from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from extraschool_api.api.security_headers import headers_for_error_responses

CONTENT_TYPE = "application/problem+json"


class ErrorCode(StrEnum):
    """Stable error codes. Add freely; never rename or reuse.

    A renamed code breaks every client that handled it, silently, because the
    handler simply stops matching.
    """

    VALIDATION_FAILED = "validation_failed"
    NOT_FOUND = "not_found"
    CONFLICT = "conflict"
    UNAUTHENTICATED = "unauthenticated"
    FORBIDDEN = "forbidden"
    RATE_LIMITED = "rate_limited"
    PAYLOAD_TOO_LARGE = "payload_too_large"
    UNPROCESSABLE = "unprocessable"
    INTERNAL = "internal_error"

    # Auth (SH-013). All four 401s are distinct because the portal does
    # something different with each: retry the form, redirect to sign-in,
    # show a message an administrator must act on, or re-fetch the CSRF
    # token. Collapsing them into one would leave the client guessing.
    INVALID_CREDENTIALS = "invalid_credentials"
    SESSION_EXPIRED = "session_expired"
    ACCOUNT_DISABLED = "account_disabled"
    PASSWORD_CHANGE_REQUIRED = "password_change_required"  # noqa: S105 - an error code
    CSRF_FAILED = "csrf_failed"
    INVALID_TOKEN = "invalid_token"  # noqa: S105 - an error code, not a token
    WEAK_PASSWORD = "weak_password"  # noqa: S105 - an error code, not a password
    #: An examiner account at the portal's door. Its own code rather than
    #: FORBIDDEN because the sign-in screen says something specific about
    #: it, and because it is the one refusal here that is not the person's
    #: mistake -- they have an account, just not for this.
    EXAMINER_ACCOUNT = "examiner_account"

    # Examiner sign-in (PT-041). Named by
    # apps/examiner/src/main/api/contract.ts, which the desktop client
    # switches on -- renaming one of these breaks an app already
    # installed on somebody's laptop.
    INVALID_CODE = "invalid_code"
    CODE_EXPIRED = "code_expired"
    TOO_MANY_ATTEMPTS = "too_many_attempts"

    # Examiner sync (PT-042). Named by
    # apps/examiner/src/main/api/sync-contract.ts, same rule as above.
    SYNC_RESET = "sync_reset"
    SESSION_REJECTED = "session_rejected"


_TITLES = {
    400: "Bad request",
    401: "Not signed in",
    403: "Not allowed",
    404: "Not found",
    409: "Conflict",
    413: "Payload too large",
    422: "Validation failed",
    429: "Too many requests",
    500: "Internal server error",
}


class ProblemError(Exception):
    """Raise this from a service; the handler below turns it into a response.

    Services raise, routers do not catch. A service that returns an error
    object instead invites a caller to ignore it.
    """

    def __init__(
        self,
        status_code: int,
        code: ErrorCode,
        detail: str,
        *,
        errors: list[dict[str, Any]] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.code = code
        self.detail = detail
        self.errors = errors
        self.headers = headers


def not_found(what: str) -> ProblemError:
    return ProblemError(status.HTTP_404_NOT_FOUND, ErrorCode.NOT_FOUND, f"{what} was not found.")


def conflict(detail: str) -> ProblemError:
    return ProblemError(status.HTTP_409_CONFLICT, ErrorCode.CONFLICT, detail)


def forbidden(detail: str = "You do not have access to this.") -> ProblemError:
    return ProblemError(status.HTTP_403_FORBIDDEN, ErrorCode.FORBIDDEN, detail)


def problem_response(
    request: Request,
    status_code: int,
    code: str,
    detail: str,
    errors: list[dict[str, Any]] | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    body: dict[str, Any] = {
        "type": f"https://errors.extraschool.app/{code}",
        "title": _TITLES.get(status_code, "Error"),
        "status": status_code,
        "detail": detail,
        "code": code,
        "instance": str(request.url.path),
    }
    # The request id lets a user quote one string and a developer find the
    # exact log line. Without it, "it failed this morning" is the whole report.
    request_id = getattr(request.state, "request_id", None)
    if request_id:
        body["request_id"] = request_id
    if errors:
        body["errors"] = errors
    # Security headers are merged here rather than left to the middleware,
    # because an unhandled exception is answered above it -- the docstring
    # on headers_for_error_responses has the detail. The caller's own
    # headers win: a 401 carries WWW-Authenticate and a 429 a Retry-After,
    # and neither is negotiable.
    return JSONResponse(
        status_code=status_code,
        content=body,
        media_type=CONTENT_TYPE,
        headers={**headers_for_error_responses(), **(headers or {})},
    )


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ProblemError)
    async def _problem(request: Request, exc: ProblemError) -> JSONResponse:
        return problem_response(
            request, exc.status_code, exc.code, exc.detail, exc.errors, exc.headers
        )

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        # Flattened so a client can map a message to a form field without
        # knowing Pydantic's internal shape.
        errors = [
            {
                "field": ".".join(str(p) for p in err["loc"][1:]) or str(err["loc"][0]),
                "message": err["msg"],
                "type": err["type"],
            }
            for err in exc.errors()
        ]
        return problem_response(
            request,
            # The literal, not status.HTTP_422_*: Starlette renamed the
            # constant from UNPROCESSABLE_ENTITY to UNPROCESSABLE_CONTENT and
            # deprecated the old name. The number has not moved in twenty
            # years and will outlive both spellings.
            422,
            ErrorCode.VALIDATION_FAILED,
            "Some of the values sent were not valid.",
            errors,
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {
            401: ErrorCode.UNAUTHENTICATED,
            403: ErrorCode.FORBIDDEN,
            404: ErrorCode.NOT_FOUND,
            409: ErrorCode.CONFLICT,
            413: ErrorCode.PAYLOAD_TOO_LARGE,
            429: ErrorCode.RATE_LIMITED,
        }.get(exc.status_code, ErrorCode.INTERNAL)
        fallback = _TITLES.get(exc.status_code, "Error")
        detail = exc.detail if isinstance(exc.detail, str) else fallback
        headers = dict(exc.headers) if exc.headers else None
        return problem_response(request, exc.status_code, code, detail, headers=headers)

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        # Never leak the exception text. It routinely contains SQL, file paths
        # and occasionally connection strings. The request id is how the
        # developer finds the traceback, which structlog has already logged.
        return problem_response(
            request,
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            ErrorCode.INTERNAL,
            "Something went wrong at our end. Quote the request id if you report this.",
        )
