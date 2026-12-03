"""Deleting a contest.

Built the way a real contest is: the master through the import, a paper
through its endpoint, submissions in the shape the reader leaves them, and
a marking run through the inline queue -- so the marks, the run items and
the rubric version they point at all exist. Those are exactly the rows the
RESTRICT links sit between; a contest with nothing in it would prove nothing
about getting past them.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import Engine, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.api.deps import task_queue
from extraschool_api.models.audit import AuditLine
from extraschool_api.models.evaluation import Evaluation, EvaluationBookmark, Module
from extraschool_api.models.folder import Folder
from extraschool_api.models.intake import Entry, Sheet, UploadBatch
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.rubric import AiResult, Rubric, RubricVersion
from extraschool_api.models.scoring_run import ScoringRun, ScoringRunItem
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import evaluations, intake
from extraschool_api.settings import Settings

from .test_evaluate import HeldQueue, MemoryStore, _entry, _run, _setup

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

#: Every table that holds a contest's rows, by the column that says whose.
OWNED = [
    Student.evaluation_id,
    Folder.evaluation_id,
    UploadBatch.evaluation_id,
    Entry.evaluation_id,
    Sheet.evaluation_id,
    Rubric.evaluation_id,
    RubricVersion.evaluation_id,
    AiResult.evaluation_id,
    ScoringRun.evaluation_id,
    EvaluationBookmark.evaluation_id,
    RoleGrant.evaluation_id,
]


class PurgingStore(MemoryStore):
    """Reads as the scorer needs, and remembers what it was told to delete."""

    def __init__(self) -> None:
        self.purged: list[str] = []

    def delete_prefix(self, prefix: str) -> int:
        self.purged.append(prefix)
        return 0


@pytest.fixture
def bucket(app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> PurgingStore:
    store = PurgingStore()
    app.state.object_store = store
    monkeypatch.setattr(intake, "object_store_for", lambda _settings: store)
    return store


def _counts(engine: Engine, evaluation_id: uuid.UUID) -> dict[str, int]:
    with SyncSession(engine) as db:
        return {
            column.class_.__tablename__: int(
                db.scalar(select(func.count()).where(column == evaluation_id)) or 0
            )
            for column in OWNED
        }


async def _marked(
    client: AsyncClient, make_evaluation: MakeEvaluation, engine: Engine, name: str
) -> Evaluation:
    """A drawing contest with students, a paper, two submissions, marked."""
    contest = make_evaluation(name, module=Module.DRAWING)
    await _setup(client, contest)
    _entry(engine, contest, "ADW1001", image=f"img/{name}/dhanish")
    _entry(engine, contest, "ADW1002", image=f"img/{name}/nila")
    await _run(client, contest)
    assert (await client.put(f"/api/evaluations/{contest.id}/pin")).status_code == 200
    return contest


def _delete(client: AsyncClient, evaluation_id: uuid.UUID) -> Awaitable[Any]:
    return client.delete(f"/api/evaluations/{evaluation_id}")


class TestDeleting:
    async def test_an_admin_deletes_it_and_everything_under_it(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
        sync_engine: Engine,
        bucket: PurgingStore,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        doomed = await _marked(client, make_evaluation, sync_engine, "Doomed")
        kept = await _marked(client, make_evaluation, sync_engine, "Kept")
        grant(make_user("scoped@extraschool.example"), Role.EVALUATOR, evaluation_id=doomed.id)

        before = _counts(sync_engine, doomed.id)
        # The rows the order matters for are really there.
        assert before["ai_results"] == 2
        assert before["entries"] == 2
        assert before["rubric_versions"] == 1
        assert before["role_grants"] == 1
        kept_before = _counts(sync_engine, kept.id)

        admin = await signed_in_as(Role.ADMIN)
        response = await _delete(client, doomed.id)
        assert response.status_code == 200, response.text
        assert response.json()["data"] == {"ok": True}

        assert set(_counts(sync_engine, doomed.id).values()) == {0}
        with SyncSession(sync_engine) as db:
            assert db.get(Evaluation, doomed.id) is None
            runs = db.scalar(select(func.count()).select_from(ScoringRunItem))
        assert runs == 2  # the other contest's two, and only those
        assert _counts(sync_engine, kept.id) == kept_before
        assert (await client.get(f"/api/evaluations/{doomed.id}")).status_code == 404
        assert (await client.get(f"/api/evaluations/{kept.id}")).status_code == 200

        # Its files are gone after it, and only its files.
        assert bucket.purged == [f"evaluations/{doomed.id}/"]

        with SyncSession(sync_engine) as db:
            line = db.scalars(select(AuditLine).where(AuditLine.action == "contest.deleted")).one()
        assert (line.evaluation_id, line.actor_id) == (None, admin.id)
        assert line.target == "Doomed 2026"
        assert line.detail["contest_id"] == str(doomed.id)
        assert (line.detail["students"], line.detail["submissions"]) == (4, 2)

    async def test_an_organiser_may_not(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        """Archiving is theirs. Deleting cannot be taken back, so it is not."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        assert (await _delete(client, contest.id)).status_code == 403
        with SyncSession(sync_engine) as db:
            assert db.get(Evaluation, contest.id) is not None

    async def test_an_admin_grant_on_the_contest_itself_is_not_enough(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        """Deleting is the platform's act, like managing accounts: a grant
        scoped to one contest does not reach it."""
        contest = make_evaluation()
        await signed_in_as(Role.ADMIN, evaluation_id=contest.id)
        assert (await _delete(client, contest.id)).status_code == 403
        with SyncSession(sync_engine) as db:
            assert db.get(Evaluation, contest.id) is not None

    async def test_a_contest_being_marked_is_refused(
        self,
        app: FastAPI,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
        bucket: PurgingStore,
    ) -> None:
        held = HeldQueue()
        app.dependency_overrides[task_queue] = lambda: held
        contest = make_evaluation("Drawing 2026", module=Module.DRAWING)
        await signed_in_as(Role.ORGANISER)
        await _setup(client, contest)
        _entry(sync_engine, contest, "ADW1001", image="img/dhanish")
        assert (await _run(client, contest))["status"] == "running"

        await signed_in_as(Role.ADMIN)
        response = await _delete(client, contest.id)
        assert response.status_code == 409
        assert "Stop the run" in response.json()["detail"]
        assert _counts(sync_engine, contest.id)["entries"] == 1
        assert bucket.purged == []

    async def test_an_unknown_contest_is_a_404(
        self, client: AsyncClient, signed_in_as: SignIn, bucket: PurgingStore
    ) -> None:
        await signed_in_as(Role.ADMIN)
        assert (await _delete(client, uuid.uuid4())).status_code == 404
        assert bucket.purged == []


class TestThePurge:
    async def test_it_will_not_touch_a_contest_that_still_exists(
        self,
        make_evaluation: MakeEvaluation,
        db_session: AsyncSession,
        settings: Settings,
        bucket: PurgingStore,
    ) -> None:
        """The payload is only an id. Sent the wrong one, it does nothing."""
        contest = make_evaluation()
        await evaluations.purge_evaluation_files(
            db_session, {"evaluation_id": str(contest.id)}, settings
        )
        assert bucket.purged == []
