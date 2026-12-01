"""Background jobs (SH-016).

Two things here are worth more than the rest put together.

The first is that `InlineQueue` really runs the handler. A fake that records
the call and returns would let a job that has been broken for three weeks
stay green, because nothing ever runs it. There is a test that enqueues a
handler which raises and asserts the exception reaches the caller.

The second is the idempotency claim. Cloud Tasks delivers at least once, so
every assertion about "ran exactly once" is really an assertion about the
unique index on `task_runs.key` doing its job under a retry.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Callable
from typing import Any

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from extraschool_api.db import get_engine
from extraschool_api.main import create_app
from extraschool_api.models.task_run import TaskRun, TaskStatus
from extraschool_api.services import tasks
from extraschool_api.services.tasks import InlineQueue, UnknownTask
from extraschool_api.settings import Settings

TASKS = "/api/_tasks"


@pytest.fixture
def registry() -> AsyncIterator[dict[str, Any]]:
    """Registers handlers for one test and takes them away again.

    The registry is module level on purpose -- registration happens at
    import time -- so a test that leaves one behind changes what the next
    test sees, and the failure lands somewhere else entirely.
    """
    before = dict(tasks._HANDLERS)
    yield tasks._HANDLERS
    tasks._HANDLERS.clear()
    tasks._HANDLERS.update(before)


@pytest_asyncio.fixture
async def db(app: FastAPI) -> AsyncIterator[AsyncSession]:
    maker = async_sessionmaker(get_engine(), expire_on_commit=False)
    async with maker() as session:
        yield session


@pytest.fixture
def unique() -> Callable[[], str]:
    """A fresh task name per test, so the module-level registry cannot leak."""

    def _name() -> str:
        return f"t{uuid.uuid4().hex[:12]}"

    return _name


# ------------------------------------------------------------- the registry


class TestRegistry:
    def test_registers_and_finds_a_handler(self, registry, unique) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        assert tasks.handler_for(name) is _handler
        assert name in tasks.registered()

    def test_an_unknown_name_is_its_own_error(self, registry) -> None:
        # So the endpoint can answer 404 and Cloud Tasks can stop retrying,
        # rather than hammering a name that will never exist.
        with pytest.raises(UnknownTask):
            tasks.handler_for("nothing-registered-this")

    def test_refuses_two_handlers_for_one_name(self, registry, unique) -> None:
        name = unique()

        @tasks.task(name)
        async def _first(session, payload, settings) -> None: ...

        with pytest.raises(RuntimeError, match="two handlers"):

            @tasks.task(name)
            async def _second(session, payload, settings) -> None: ...


# ------------------------------------------------------------ InlineQueue


class TestInlineQueue:
    async def test_actually_runs_the_handler(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()
        seen: list[dict] = []

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            seen.append(payload)

        queue = InlineQueue(session=db, settings=settings)
        await queue.enqueue(name, {"word": "atlas"})
        assert seen == [{"word": "atlas"}]

    async def test_a_failing_job_fails_the_caller(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        """The entire reason InlineQueue runs the handler rather than
        recording the call.

        A fake would let a job that has been broken for three weeks stay
        green, and the first anyone would hear of it is a retry storm in
        staging.
        """
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            raise ValueError("the job is broken")

        with pytest.raises(ValueError, match="the job is broken"):
            await InlineQueue(session=db, settings=settings).enqueue(name)

    async def test_records_what_passed_through(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        queue = InlineQueue(session=db, settings=settings)
        await queue.enqueue(name, {"a": 1}, key="k1")
        assert queue.enqueued == [(name, {"a": 1}, "k1")]

    async def test_unknown_task_raises_at_enqueue(
        self, db: AsyncSession, settings: Settings, registry
    ) -> None:
        # Locally the mistake surfaces where it was made, not as a 404 in a
        # queue log nobody is reading.
        with pytest.raises(UnknownTask):
            await InlineQueue(session=db, settings=settings).enqueue("never-registered")

    async def test_generates_a_key_when_none_is_given(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        queue = InlineQueue(session=db, settings=settings)
        first = await queue.enqueue(name)
        second = await queue.enqueue(name)
        # Distinct, because it is the caller who knows whether two requests
        # mean the same work. Guessing would silently drop the second.
        assert first != second

    async def test_refuses_a_key_too_long_to_store(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        with pytest.raises(ValueError, match="longer than"):
            await InlineQueue(session=db, settings=settings).enqueue(name, key="k" * 201)


# -------------------------------------------------------------- CloudTasks


class TestCloudTasksQueue:
    def test_refuses_to_start_without_its_configuration(self) -> None:
        """At construction, not at the first enqueue.

        A deploy missing an env var should fail while somebody is watching
        it, not three days later on the first word somebody edits.
        """
        # Every field set explicitly: Settings reads .env, and a developer
        # who happens to have GOOGLE_CLOUD_PROJECT exported would otherwise
        # see a different failure from CI.
        settings = Settings(
            environment="staging",
            secret_key="x" * 32,
            database_url="postgresql+psycopg://u:p@127.0.0.1:5432/d",  # type: ignore[arg-type]
            task_queue_backend="cloudtasks",
            google_cloud_project="",
            cloud_tasks_queue="",
            task_handler_base_url="",
            cloud_tasks_service_account="",
        )
        with pytest.raises(RuntimeError) as caught:
            tasks.CloudTasksQueue(settings)

        message = str(caught.value)
        for name in (
            "GOOGLE_CLOUD_PROJECT",
            "CLOUD_TASKS_QUEUE",
            "TASK_HANDLER_BASE_URL",
            "CLOUD_TASKS_SERVICE_ACCOUNT",
        ):
            assert name in message

    async def test_each_task_carries_the_dispatch_deadline(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Cloud Tasks' own default is 10 minutes; the service allows 15.

        Left at the default, a slow scoring chunk is retried while it is
        still working, and the retry is refused as already running.
        """
        from google.cloud import tasks_v2

        sent: list[dict[str, Any]] = []

        class _Client:
            def queue_path(self, project: str, location: str, queue: str) -> str:
                return f"projects/{project}/locations/{location}/queues/{queue}"

            def create_task(self, parent: str, task: dict[str, Any]) -> None:
                sent.append(task)

        monkeypatch.setattr(tasks_v2, "CloudTasksClient", _Client)
        settings = Settings(
            environment="staging",
            secret_key="x" * 32,
            database_url="postgresql+psycopg://u:p@127.0.0.1:5432/d",  # type: ignore[arg-type]
            task_queue_backend="cloudtasks",
            google_cloud_project="p",
            cloud_tasks_queue="q",
            task_handler_base_url="https://api.example",
            cloud_tasks_service_account="tasks@p.iam.gserviceaccount.com",
            task_dispatch_deadline_s=900,
        )
        await tasks.CloudTasksQueue(settings).enqueue("anything", {}, key="k")

        assert sent[0]["dispatch_deadline"].seconds == 900

    def test_build_queue_picks_inline_locally(self, settings: Settings) -> None:
        assert isinstance(tasks.build_queue(settings, session=None), InlineQueue)  # type: ignore[arg-type]


# ------------------------------------------------------------ idempotency


class TestRunningAJob:
    async def test_records_a_success(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        outcome = await tasks.run(db, name, {}, key="k-success", settings=settings)
        assert outcome.ran is True
        assert outcome.status == TaskStatus.SUCCEEDED

        row = (await db.execute(select(TaskRun).where(TaskRun.key == "k-success"))).scalar_one()
        assert row.status == TaskStatus.SUCCEEDED
        assert row.finished_at is not None
        assert row.error is None

    async def test_a_second_delivery_does_not_run_it_again(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        """Cloud Tasks delivers at least once. This is the claim doing its job."""
        name = unique()
        runs: list[int] = []

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            runs.append(1)

        first = await tasks.run(db, name, {}, key="k-once", settings=settings)
        second = await tasks.run(db, name, {}, key="k-once", settings=settings)

        assert len(runs) == 1
        assert first.ran is True
        assert second.ran is False
        assert second.status == TaskStatus.SUCCEEDED

    async def test_different_keys_run_separately(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()
        runs: list[str] = []

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            runs.append(payload["id"])

        await tasks.run(db, name, {"id": "a"}, key="k-a", settings=settings)
        await tasks.run(db, name, {"id": "b"}, key="k-b", settings=settings)
        assert runs == ["a", "b"]

    async def test_a_failure_is_recorded_and_re_raised(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            raise ValueError("nope")

        with pytest.raises(ValueError):
            await tasks.run(db, name, {}, key="k-fail", settings=settings)

        row = (await db.execute(select(TaskRun).where(TaskRun.key == "k-fail"))).scalar_one()
        assert row.status == TaskStatus.FAILED
        assert "nope" in (row.error or "")

    async def test_a_failed_job_may_be_retried(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        """Which is the whole point of letting Cloud Tasks retry it.

        A claim that stayed locked after a failure would mean the first
        failure was final, and the queue's retry policy would be decoration.
        """
        name = unique()
        attempts: list[int] = []

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            attempts.append(1)
            if len(attempts) == 1:
                raise ValueError("transient")

        with pytest.raises(ValueError):
            await tasks.run(db, name, {}, key="k-retry", settings=settings)

        outcome = await tasks.run(db, name, {}, key="k-retry", settings=settings, attempt=1)
        assert outcome.ran is True
        assert len(attempts) == 2

        row = (await db.execute(select(TaskRun).where(TaskRun.key == "k-retry"))).scalar_one()
        assert row.status == TaskStatus.SUCCEEDED
        assert row.error is None

    async def test_a_delivery_that_arrives_mid_run_is_refused(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        # A row left in 'running' is what a still-executing delivery, or one
        # whose instance died, looks like to the next arrival.
        await db.execute(
            text("INSERT INTO task_runs (key, task, status) VALUES (:k, :t, 'running')"),
            {"k": "k-busy", "t": name},
        )
        await db.commit()

        with pytest.raises(tasks.AlreadyRunning):
            await tasks.run(db, name, {}, key="k-busy", settings=settings)

    async def test_a_claim_whose_lease_ran_out_is_taken_over(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        """The delivery that held it died: the request timed out, or the
        instance went away. Refusing it for ever would leave the work undone
        and, for a scoring run, the contest unable to start another."""
        name = unique()
        ran: list[int] = []

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            ran.append(1)

        await db.execute(
            text(
                "INSERT INTO task_runs (key, task, status, created_at, updated_at) "
                "VALUES (:k, :t, 'running', now() - make_interval(secs => :age), "
                "now() - make_interval(secs => :age))"
            ),
            {"k": "k-dead", "t": name, "age": settings.task_claim_lease_s + 60},
        )
        await db.commit()

        outcome = await tasks.run(db, name, {}, key="k-dead", settings=settings, attempt=3)
        assert outcome.ran is True
        assert ran == [1]

        row = (await db.execute(select(TaskRun).where(TaskRun.key == "k-dead"))).scalar_one()
        assert row.status == TaskStatus.SUCCEEDED
        assert row.attempt == 3

    async def test_a_claim_inside_its_lease_is_still_refused(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        # Older than a quick job, younger than the lease: still somebody's.
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        await db.execute(
            text(
                "INSERT INTO task_runs (key, task, status, created_at, updated_at) "
                "VALUES (:k, :t, 'running', now() - make_interval(secs => :age), "
                "now() - make_interval(secs => :age))"
            ),
            {"k": "k-slow", "t": name, "age": settings.task_claim_lease_s - 60},
        )
        await db.commit()

        with pytest.raises(tasks.AlreadyRunning):
            await tasks.run(db, name, {}, key="k-slow", settings=settings)

    async def test_an_unknown_task_never_claims_a_key(
        self, db: AsyncSession, settings: Settings, registry
    ) -> None:
        # Otherwise a typo would poison the key for the real task.
        with pytest.raises(UnknownTask):
            await tasks.run(db, "not-registered", {}, key="k-unknown", settings=settings)

        left = (
            await db.execute(select(TaskRun).where(TaskRun.key == "k-unknown"))
        ).scalar_one_or_none()
        assert left is None

    async def test_the_error_is_truncated(
        self, db: AsyncSession, settings: Settings, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            raise ValueError("x" * 5000)

        with pytest.raises(ValueError):
            await tasks.run(db, name, {}, key="k-long", settings=settings)

        row = (await db.execute(select(TaskRun).where(TaskRun.key == "k-long"))).scalar_one()
        assert row.error is not None
        assert len(row.error) <= 2000


# ------------------------------------------------------------- the endpoint


class TestHandlerEndpoint:
    async def test_runs_a_registered_task(self, client: AsyncClient, registry, unique) -> None:
        name = unique()
        seen: list[dict] = []

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            seen.append(payload)

        response = await client.post(
            f"{TASKS}/{name}", json={"word": "atlas"}, headers={"X-Task-Key": "k-http"}
        )
        assert response.status_code == 200, response.text
        assert response.json() == {
            "task": name,
            "key": "k-http",
            "status": "succeeded",
            "ran": True,
        }
        assert seen == [{"word": "atlas"}]

    async def test_an_unknown_task_is_404_not_500(self, client: AsyncClient, registry) -> None:
        # Cloud Tasks gives up on a 404. A 500 would be retried for an hour
        # against a name that will never exist.
        response = await client.post(f"{TASKS}/nothing-registered", json={})
        assert response.status_code == 404

    async def test_a_second_delivery_answers_200_without_running(
        self, client: AsyncClient, registry, unique
    ) -> None:
        name = unique()
        runs: list[int] = []

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            runs.append(1)

        headers = {"X-Task-Key": "k-dup"}
        first = await client.post(f"{TASKS}/{name}", json={}, headers=headers)
        second = await client.post(f"{TASKS}/{name}", json={}, headers=headers)

        assert first.json()["ran"] is True
        # 200 so the queue stops retrying: the work is done.
        assert second.status_code == 200
        assert second.json()["ran"] is False
        assert len(runs) == 1

    async def test_a_handler_that_raises_is_a_500(
        self, tolerant_client: AsyncClient, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            raise ValueError("boom")

        response = await tolerant_client.post(f"{TASKS}/{name}", json={})
        assert response.status_code == 500
        # The 500 handler must never leak the exception text.
        assert "boom" not in response.text

    async def test_uses_the_cloud_tasks_name_when_no_key_is_given(
        self, client: AsyncClient, registry, unique
    ) -> None:
        """Stable across that task's retries, and unique between tasks.

        Falling back to a fresh UUID would make every retry a new claim and
        defeat the whole mechanism.
        """
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        headers = {"X-CloudTasks-TaskName": "projects/p/locations/l/queues/q/tasks/123"}
        first = await client.post(f"{TASKS}/{name}", json={}, headers=headers)
        second = await client.post(f"{TASKS}/{name}", json={}, headers=headers)

        assert first.json()["key"] == headers["X-CloudTasks-TaskName"]
        assert second.json()["ran"] is False

    async def test_an_empty_body_is_a_task_with_no_arguments(
        self, client: AsyncClient, registry, unique
    ) -> None:
        name = unique()
        seen: list[dict] = []

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            seen.append(payload)

        response = await client.post(f"{TASKS}/{name}")
        assert response.status_code == 200
        assert seen == [{}]

    @pytest.mark.parametrize("body", [b"not json", b"[1, 2]", b'"a string"'])
    async def test_a_body_that_is_not_an_object_is_422(
        self, client: AsyncClient, registry, unique, body: bytes
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        response = await client.post(
            f"{TASKS}/{name}", content=body, headers={"Content-Type": "application/json"}
        )
        assert response.status_code == 422

    async def test_is_not_in_the_openapi_schema(self, client: AsyncClient) -> None:
        """No browser should call this, and a generated client method is an
        invitation."""
        schema = (await client.get("/openapi.json")).json()
        assert not [path for path in schema["paths"] if "_tasks" in path]


# ------------------------------------------------------------------- access


class TestVerification:
    """The handler must refuse anyone who is not the queue.

    These build their own app rather than using the `client` fixture,
    because the thing under test is what happens when `environment` is not
    local -- and the fixture's settings are deliberately local.
    """

    @pytest_asyncio.fixture
    async def deployed(self, settings: Settings) -> AsyncIterator[AsyncClient]:
        staging = settings.model_copy(
            update={
                "environment": "staging",
                "cloud_tasks_service_account": "tasks@example.iam.gserviceaccount.com",
                "task_handler_base_url": "https://api.example",
            }
        )
        application = create_app(staging)
        async with application.router.lifespan_context(application):
            transport = ASGITransport(app=application)
            async with AsyncClient(transport=transport, base_url="http://test") as c:
                yield c

    async def test_refuses_a_caller_with_no_token(
        self, deployed: AsyncClient, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            raise AssertionError("must not run")

        response = await deployed.post(f"{TASKS}/{name}", json={})
        assert response.status_code == 401

    async def test_refuses_a_token_that_is_not_google_signed(
        self, deployed: AsyncClient, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            raise AssertionError("must not run")

        response = await deployed.post(
            f"{TASKS}/{name}", json={}, headers={"Authorization": "Bearer made.up.token"}
        )
        assert response.status_code == 401

    async def test_says_nothing_about_which_check_failed(
        self, deployed: AsyncClient, registry, unique
    ) -> None:
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        response = await deployed.post(f"{TASKS}/{name}", json={})
        assert "service account" not in response.text
        assert "token" not in response.json()["detail"].lower()

    async def test_an_unset_service_account_does_not_mean_allow_anyone(
        self, settings: Settings, registry, unique
    ) -> None:
        """A deploy that lost the env var must close the door, not open it."""
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None:
            raise AssertionError("must not run")

        staging = settings.model_copy(
            update={"environment": "staging", "cloud_tasks_service_account": ""}
        )
        application = create_app(staging)
        async with application.router.lifespan_context(application):
            transport = ASGITransport(app=application)
            async with AsyncClient(transport=transport, base_url="http://test") as c:
                response = await c.post(f"{TASKS}/{name}", json={})
        assert response.status_code == 401

    async def test_local_needs_no_token(self, client: AsyncClient, registry, unique) -> None:
        # There is no metadata server to verify against on a laptop, and the
        # inline queue never makes an HTTP call anyway.
        name = unique()

        @tasks.task(name)
        async def _handler(session, payload, settings) -> None: ...

        assert (await client.post(f"{TASKS}/{name}", json={})).status_code == 200


class TestEveryHandlerIsReachable:
    """A handler nothing imports is a 404 the queue treats as permanent.

    Found on 2026-11-23: adding a word in the portal enqueued
    `generate_word_audio`, the name was not registered because nothing
    imported the module that declares it, and the word was saved with no
    recording and no error anywhere. The decorator had run in the tests,
    which import the module directly, so the suite was green throughout.
    """

    def test_the_app_registers_every_name_the_code_enqueues(self) -> None:
        import extraschool_api.main  # noqa: F401  (registers the handlers)
        from extraschool_api.services.tasks import registered

        # Every name any caller passes to enqueue(). Add to this list when
        # a new job is introduced, which is the point: the list is the
        # contract between a caller and a handler that live apart.
        enqueued = {
            "send_email",
            "read_batch",
            "generate_word_audio",
            "backfill_word_audio",
        }
        missing = enqueued - set(registered())
        assert not missing, f"enqueued but never registered: {sorted(missing)}"
