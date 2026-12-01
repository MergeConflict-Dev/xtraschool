"""Background work (SH-016).

A job is a POST to an authenticated endpoint on this same service, enqueued
through Cloud Tasks. There is no worker process, no Celery and no broker --
ADR 0007 -- which means retries, backoff, rate limiting and scheduling are
queue *configuration* rather than library code, and nothing is running at
three in the morning in July waiting for a message that never comes.

Two adapters behind one port:

* `CloudTasksQueue` when deployed. Creates a task; Cloud Tasks calls the
  handler back with an OIDC token.
* `InlineQueue` locally and in tests, which runs the handler **in-process,
  immediately**. That is the important one. A fake that merely records the
  call lets a job that has been broken for three weeks stay green, because
  nothing ever runs it; running it for real means a failing job fails in the
  test that enqueued it, with a stack trace, on the developer's machine.

Handlers register by name:

    @task("generate_word_audio")
    async def generate_word_audio(session, payload, settings) -> None:
        ...

The name is in the URL and in the queue, so it is API surface: renaming one
strands every task already enqueued under the old name.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.models.task_run import MAX_KEY_LENGTH, TaskRun, TaskStatus
from extraschool_api.settings import Settings

log = structlog.get_logger()

#: Every handler takes the same three things. Settings is in the
#: signature rather than fetched inside, because `get_settings()` is an
#: lru_cached read of the environment while the app was built from an
#: explicit object -- a split that has already caused one bug here (see
#: get_app_settings in db.py), and a job is exactly where it would go
#: unnoticed.
Handler = Callable[[AsyncSession, dict[str, Any], Settings], Awaitable[None]]

#: name -> handler. Module level because registration happens at import time,
#: which is the only moment every handler module is guaranteed to have been
#: loaded exactly once.
_HANDLERS: dict[str, Handler] = {}


class UnknownTask(Exception):
    """A name nothing registered.

    Worth its own type: the handler endpoint turns it into a 404, and Cloud
    Tasks stops retrying a 404 rather than hammering a name that will never
    exist.
    """


def task(name: str) -> Callable[[Handler], Handler]:
    def register(handler: Handler) -> Handler:
        if name in _HANDLERS:
            raise RuntimeError(f"two handlers are registered for {name!r}")
        _HANDLERS[name] = handler
        return handler

    return register


def handler_for(name: str) -> Handler:
    found = _HANDLERS.get(name)
    if found is None:
        raise UnknownTask(name)
    return found


def registered() -> list[str]:
    return sorted(_HANDLERS)


# ------------------------------------------------------------------- the port


class TaskQueue(Protocol):
    async def enqueue(
        self,
        name: str,
        payload: dict[str, Any] | None = None,
        *,
        key: str | None = None,
        delay: timedelta | None = None,
    ) -> str:
        """Schedules `name` to run, and returns the idempotency key used."""
        ...


def _key_for(name: str, key: str | None) -> str:
    """The caller's key, or one that is unique to this enqueue.

    A generated key makes the job run once per enqueue, which is the right
    default: it is the caller who knows whether two requests mean the same
    work, and guessing on their behalf would silently drop the second.
    """
    chosen = key or f"{name}:{uuid.uuid4()}"
    if len(chosen) > MAX_KEY_LENGTH:
        raise ValueError(f"idempotency key is longer than {MAX_KEY_LENGTH} characters")
    return chosen


@dataclass
class InlineQueue:
    """Runs the handler now, in this process, on this session.

    Used locally and in every test. It deliberately does **not** swallow the
    handler's exception: a job that fails has to fail the thing that enqueued
    it, or the first anyone hears of it is a retry storm in staging.

    It runs on the caller's session, inside the caller's transaction, which
    is not what production does -- there the handler gets its own request and
    its own session. The difference is real and worth knowing: a job that
    depends on seeing data the caller has not committed yet works here and
    fails when deployed. `delay` is likewise ignored rather than slept
    through, because a test that waits ten minutes is a test nobody runs.
    """

    session: AsyncSession
    settings: Settings
    #: Every (name, payload, key) that passed through, for assertions.
    enqueued: list[tuple[str, dict[str, Any], str]] = field(default_factory=list)

    async def enqueue(
        self,
        name: str,
        payload: dict[str, Any] | None = None,
        *,
        key: str | None = None,
        delay: timedelta | None = None,
    ) -> str:
        body = payload or {}
        chosen = _key_for(name, key)
        self.enqueued.append((name, body, chosen))

        handler = handler_for(name)
        log.info("task_inline", task=name, key=chosen)
        await handler(self.session, body, self.settings)
        return chosen


class CloudTasksQueue:
    """Creates a Cloud Tasks task that calls this service back.

    The client is built once and reused: constructing one opens a gRPC
    channel and discovers credentials, which is not something to do per
    enqueue on a service that scales to zero and back.
    """

    def __init__(self, settings: Settings) -> None:
        missing = [
            name
            for name, value in (
                ("GOOGLE_CLOUD_PROJECT", settings.google_cloud_project),
                ("CLOUD_TASKS_QUEUE", settings.cloud_tasks_queue),
                ("TASK_HANDLER_BASE_URL", settings.task_handler_base_url),
                ("CLOUD_TASKS_SERVICE_ACCOUNT", settings.cloud_tasks_service_account),
            )
            if not value
        ]
        if missing:
            # At construction, not at the first enqueue. A deploy that is
            # missing one of these should fail while somebody is watching it,
            # not three days later on the first word somebody edits.
            raise RuntimeError(f"cloudtasks backend needs: {', '.join(missing)}")

        from google.cloud import tasks_v2

        self._settings = settings
        self._client = tasks_v2.CloudTasksClient()
        self._parent = self._client.queue_path(
            settings.google_cloud_project,
            settings.cloud_tasks_location,
            settings.cloud_tasks_queue,
        )

    async def enqueue(
        self,
        name: str,
        payload: dict[str, Any] | None = None,
        *,
        key: str | None = None,
        delay: timedelta | None = None,
    ) -> str:
        from google.cloud import tasks_v2
        from google.protobuf import duration_pb2, timestamp_pb2

        body = payload or {}
        chosen = _key_for(name, key)
        settings = self._settings

        request: dict[str, Any] = {
            # Cloud Tasks' default is 10 minutes, which says nothing about
            # the 15 the service allows a request. Set to match, so a slow
            # scoring chunk is not retried while it is still working.
            "dispatch_deadline": duration_pb2.Duration(seconds=settings.task_dispatch_deadline_s),
            "http_request": {
                "http_method": tasks_v2.HttpMethod.POST,
                "url": f"{settings.task_handler_base_url}{settings.api_prefix}/_tasks/{name}",
                "headers": {
                    "Content-Type": "application/json",
                    # The handler reads this rather than inventing its own,
                    # so a retry of the same task reuses the same claim.
                    TASK_KEY_HEADER: chosen,
                },
                "body": json.dumps(body).encode(),
                # The handler verifies this token itself; Cloud Run does
                # not, since the service admits anonymous callers so that
                # Firebase Hosting's rewrite can reach it. The audience is
                # the service's own URL, which is what makes a token minted
                # for some other service useless here -- and it is only
                # enforced when TASK_HANDLER_BASE_URL is set, which is the
                # same setting that builds the url above.
                "oidc_token": {
                    "service_account_email": settings.cloud_tasks_service_account,
                    "audience": settings.task_handler_base_url,
                },
            },
        }

        if delay is not None:
            when = timestamp_pb2.Timestamp()
            when.FromDatetime(datetime.now(UTC) + delay)
            request["schedule_time"] = when

        # The SDK is synchronous. A thread rather than blocking the event
        # loop, because enqueueing happens inside request handlers.
        import anyio

        await anyio.to_thread.run_sync(
            lambda: self._client.create_task(parent=self._parent, task=request)
        )
        log.info("task_enqueued", task=name, key=chosen)
        return chosen


#: Cloud Tasks sets these on every delivery. The retry count is logged rather
#: than acted on: deciding to give up is the queue's job, configured in
#: Terraform, and a handler that counts its own attempts has quietly become a
#: second retry policy that disagrees with the first.
TASK_KEY_HEADER = "X-Task-Key"
CLOUD_TASKS_NAME_HEADER = "X-CloudTasks-TaskName"
CLOUD_TASKS_RETRY_HEADER = "X-CloudTasks-TaskRetryCount"


def build_queue(settings: Settings, session: AsyncSession) -> TaskQueue:
    if settings.task_queue_backend == "cloudtasks":
        return CloudTasksQueue(settings)
    return InlineQueue(session=session, settings=settings)


# ------------------------------------------------------------- running a job


@dataclass(frozen=True)
class Outcome:
    status: str
    key: str
    #: True when this delivery did the work, false when it was a duplicate.
    ran: bool


class AlreadyRunning(Exception):
    """Another delivery holds the claim.

    The handler answers 409 and Cloud Tasks retries with backoff, by which
    time the first attempt has either finished -- and the retry is a no-op --
    or died, and the retry takes over.
    """


async def run(
    session: AsyncSession,
    name: str,
    payload: dict[str, Any],
    *,
    key: str,
    settings: Settings,
    attempt: int = 0,
) -> Outcome:
    """Claims the key, runs the handler, records what happened.

    The claim is committed before the handler starts. That is deliberate: the
    alternative -- claiming inside the handler's own transaction -- rolls the
    claim back on every failure, which turns a job that always fails into a
    job that always retries from scratch and never records that it failed.

    Its failure mode is a process that dies mid-job -- the request timed out,
    the instance went away -- leaving the row `running` with nobody behind
    it. So a claim is a lease: one still `running` after
    `task_claim_lease_s` is taken over by the next delivery. The lease is
    longer than both the Cloud Run timeout and the dispatch deadline, so a
    delivery that is still alive always finishes before it expires.
    """
    handler = handler_for(name)

    claimed = await _claim(session, name, key, attempt, lease_s=settings.task_claim_lease_s)
    if claimed is not None:
        return claimed

    try:
        await handler(session, payload, settings)
    except Exception as exc:
        await session.rollback()
        await _finish(session, key, TaskStatus.FAILED, error=str(exc))
        # Re-raised so the endpoint answers 500 and Cloud Tasks retries. A
        # handler that swallows its own failure is a job that silently does
        # not happen.
        raise
    else:
        await session.commit()
        await _finish(session, key, TaskStatus.SUCCEEDED)
        return Outcome(status=TaskStatus.SUCCEEDED, key=key, ran=True)


async def _claim(
    session: AsyncSession, name: str, key: str, attempt: int, *, lease_s: int
) -> Outcome | None:
    """Returns None when this delivery won the claim and should do the work."""
    statement = (
        insert(TaskRun)
        .values(key=key, task=name, status=TaskStatus.RUNNING.value, attempt=attempt)
        .on_conflict_do_nothing(index_elements=[TaskRun.key])
        .returning(TaskRun.id)
    )
    won = (await session.execute(statement)).scalar_one_or_none()
    await session.commit()

    if won is not None:
        return None

    existing = (await session.execute(select(TaskRun).where(TaskRun.key == key))).scalar_one()

    if existing.status == TaskStatus.SUCCEEDED:
        # 200, so Cloud Tasks stops retrying. The work is done.
        log.info("task_already_done", task=name, key=key)
        return Outcome(status=TaskStatus.SUCCEEDED, key=key, ran=False)

    retake = (
        update(TaskRun)
        .where(TaskRun.key == key)
        .values(status=TaskStatus.RUNNING.value, attempt=attempt, error=None, finished_at=None)
        .returning(TaskRun.id)
    )
    if existing.status == TaskStatus.RUNNING:
        # Held by another delivery -- unless the lease ran out, which means
        # that delivery died. Compared in the database, on its clock, and
        # conditional, so two retries that both find it expired cannot both
        # take it. Writing the row moves updated_at, which renews the lease.
        retake = retake.where(
            TaskRun.status == TaskStatus.RUNNING.value,
            TaskRun.updated_at < func.now() - timedelta(seconds=lease_s),
        )
    else:
        # Failed before. Take the claim back and try again -- conditional
        # for the same reason.
        retake = retake.where(TaskRun.status == TaskStatus.FAILED.value)

    taken = (await session.execute(retake)).scalar_one_or_none()
    await session.commit()
    if taken is None:
        raise AlreadyRunning(key)
    if existing.status == TaskStatus.RUNNING:
        log.warning("task_claim_expired", task=name, key=key, attempt=attempt)
    return None


async def _finish(
    session: AsyncSession, key: str, status: TaskStatus, *, error: str | None = None
) -> None:
    await session.execute(
        update(TaskRun)
        .where(TaskRun.key == key)
        .values(
            status=status.value,
            finished_at=datetime.now(UTC),
            # Bounded: a traceback-shaped exception message should not be
            # able to make this row enormous.
            error=(error or "")[:2000] or None,
        )
    )
    await session.commit()


__all__ = [
    "CLOUD_TASKS_NAME_HEADER",
    "CLOUD_TASKS_RETRY_HEADER",
    "TASK_KEY_HEADER",
    "AlreadyRunning",
    "CloudTasksQueue",
    "InlineQueue",
    "Outcome",
    "TaskQueue",
    "UnknownTask",
    "build_queue",
    "handler_for",
    "registered",
    "run",
    "task",
]
