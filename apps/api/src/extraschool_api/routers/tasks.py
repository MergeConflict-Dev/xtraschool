"""The job handler endpoints (SH-016).

`POST /api/_tasks/{name}` is how a background job runs. Cloud Tasks calls it
with an OIDC token; there is no worker process to deploy and nothing to
restart.

**This endpoint is not part of the public API.** It is excluded from the
OpenAPI schema, which keeps it out of the generated TypeScript client -- no
browser should ever call it, and a method on the client is an invitation.
The underscore in the path says the same thing to a human reading a log.

Two things stop anyone else invoking it, and the check in this module is
the one that matters:

1. The OIDC token is verified here -- signature, issuer, audience -- and the
   email in it must be the service account Terraform created for the queue.
2. The task name must be registered. An unknown name is a 404, which Cloud
   Tasks treats as permanent and stops retrying, rather than a 500 it would
   hammer for an hour.

There used to be a third, and it is worth saying plainly that it is gone:
Cloud Run no longer rejects an unauthenticated caller. Firebase Hosting's
rewrite reaches the service anonymously and cannot be made to do otherwise,
so SH-023 set `invoker_iam_disabled` on the service and the platform now
admits anyone. That deliberate change is exactly the "loosened by accident"
case this module was written to survive, which is why the token is checked
here rather than trusted from the deployment.

Status codes here are a retry policy, so they are chosen rather than
defaulted:

* 200 — done, or already done. Stop.
* 404 — no such task. Stop; retrying will never help.
* 409 — another delivery holds the claim. Retry later.
* 500 — the handler raised. Retry with backoff.
"""

from __future__ import annotations

from typing import Any

import structlog
from fastapi import APIRouter, Request, Response, status

from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.db import SessionDep, SettingsDep
from extraschool_api.services import tasks as task_service
from extraschool_api.settings import Settings

router = APIRouter(prefix="/_tasks", tags=["tasks"], include_in_schema=False)
log = structlog.get_logger()

#: Google's issuers for an identity token.
_ISSUERS = ("https://accounts.google.com", "accounts.google.com")


def _unauthenticated(detail: str) -> ProblemError:
    """One message for every rejection.

    A caller that is not Cloud Tasks has nothing to gain from knowing which
    check it failed, and spelling it out maps the lock for whoever is trying
    the handle.
    """
    log.warning("task_auth_failed", reason=detail)
    return ProblemError(
        status.HTTP_401_UNAUTHORIZED,
        ErrorCode.UNAUTHENTICATED,
        "This endpoint is called by the task queue.",
    )


def verify_caller(request: Request, settings: Settings) -> None:
    """Refuses anyone who is not the queue's service account.

    Skipped entirely when the environment is local, where there is no Google
    metadata server to verify a token against and the inline queue never
    makes an HTTP call in the first place. It is enforced everywhere else,
    including staging -- a check that only runs in production is a check
    nobody has ever seen work.
    """
    if settings.environment == "local":
        return

    expected = settings.cloud_tasks_service_account
    if not expected:
        # An empty setting must not mean "allow anyone". A deploy that lost
        # the env var would otherwise open the handler to the internet.
        raise _unauthenticated("no service account configured")

    header = request.headers.get("Authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise _unauthenticated("no bearer token")

    try:
        from google.auth.transport import requests as google_requests
        from google.oauth2 import id_token

        claims = id_token.verify_oauth2_token(
            token,
            google_requests.Request(),
            audience=settings.task_handler_base_url or None,
        )
    except Exception as exc:  # the library raises several unrelated types
        raise _unauthenticated(f"token rejected: {type(exc).__name__}") from exc

    if claims.get("iss") not in _ISSUERS:
        raise _unauthenticated("wrong issuer")

    if claims.get("email") != expected:
        raise _unauthenticated("wrong service account")

    if not claims.get("email_verified", False):
        raise _unauthenticated("unverified email")


async def _payload(request: Request) -> dict[str, Any]:
    """The body, or an empty object.

    A task with no arguments is legitimate and Cloud Tasks sends it as an
    empty body; failing on that would make the no-argument case the awkward
    one.
    """
    raw = await request.body()
    if not raw:
        return {}
    try:
        import json

        parsed = json.loads(raw)
    except ValueError as exc:
        raise ProblemError(422, ErrorCode.VALIDATION_FAILED, "The task body is not JSON.") from exc

    if not isinstance(parsed, dict):
        raise ProblemError(422, ErrorCode.VALIDATION_FAILED, "The task body must be an object.")
    return parsed


@router.post("/{name}", summary="Run a background job")
async def run_task(
    request: Request,
    response: Response,
    session: SessionDep,
    settings: SettingsDep,
    name: str,
) -> dict[str, Any]:
    verify_caller(request, settings)

    payload = await _payload(request)

    # The key the enqueuer chose, or the task's own name, which Cloud Tasks
    # keeps stable across that task's retries. Falling back to a fresh UUID
    # would make every retry a new claim and defeat the whole mechanism.
    key = (
        request.headers.get(task_service.TASK_KEY_HEADER)
        or request.headers.get(task_service.CLOUD_TASKS_NAME_HEADER)
        or f"{name}:no-key"
    )
    attempt = int(request.headers.get(task_service.CLOUD_TASKS_RETRY_HEADER) or 0)

    structlog.contextvars.bind_contextvars(task=name, task_key=key, attempt=attempt)

    try:
        outcome = await task_service.run(
            session, name, payload, key=key, settings=settings, attempt=attempt
        )
    except task_service.UnknownTask as exc:
        # 404 and not 500: Cloud Tasks gives up on a 404, and a name nothing
        # registers will not start existing on the fourth attempt.
        raise ProblemError(
            status.HTTP_404_NOT_FOUND,
            ErrorCode.NOT_FOUND,
            f"No task is registered as {name!r}.",
        ) from exc
    except task_service.AlreadyRunning as exc:
        raise ProblemError(
            status.HTTP_409_CONFLICT,
            ErrorCode.CONFLICT,
            "This job is already running. It will be retried.",
        ) from exc

    log.info("task_finished", ran=outcome.ran, status=outcome.status)
    response.status_code = status.HTTP_200_OK
    return {"task": name, "key": outcome.key, "status": outcome.status, "ran": outcome.ran}
