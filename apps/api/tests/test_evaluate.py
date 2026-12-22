"""Marking runs: the Evaluate step (PT-022).

Students come in through the real master import, papers through the real
endpoint; submissions are written straight to the database in the shape the
reader leaves them in. Runs go through the inline queue, which works the
whole chain of `score_run` tasks before the POST returns.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from decimal import Decimal
from io import BytesIO
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import Engine, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.api.deps import task_queue
from extraschool_api.models.audit import AuditLine
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import BatchStatus, Entry, Reading, Sheet, UploadBatch
from extraschool_api.models.rubric import AiResult
from extraschool_api.models.scoring_run import ScoringRun
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import intake, runs
from extraschool_api.services.scorer import FakeScorer
from extraschool_api.services.storage import SignedUrl
from extraschool_api.settings import Settings

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

STUDENTS = [
    ("DHANISH A", "I - A1", "ADW1001"),
    ("NILA S", "I - A1", "ADW1002"),
    ("RIYA K", "VII - B", "ADW1003"),
    ("ARUN P", "II - A", "ADW1004"),
]

PAPER = {
    "name": "Classes I-III",
    "classes": [1, 2, 3],
    "criteria": [
        {"name": "Proper tracing and joining", "max": 2},
        {"name": "Colouring without leaving gaps", "max": 2},
    ],
}


class MemoryStore:
    """Every image reads as its own key; one named `broken` cannot be read."""

    def upload_url(self, key: str, *, content_type: str) -> SignedUrl:
        raise NotImplementedError

    def download_url(self, key: str, *, download_as: str | None = None) -> SignedUrl:
        raise NotImplementedError

    def size(self, key: str) -> int | None:
        return None

    def read(self, key: str) -> bytes:
        if "broken" in key:
            raise FileNotFoundError(key)
        return key.encode()

    def write(self, key: str, data: bytes, *, content_type: str) -> None:
        raise NotImplementedError


class HeldQueue:
    """Records what was enqueued and runs none of it, so a run stays going."""

    def __init__(self) -> None:
        self.enqueued: list[tuple[str, dict[str, Any], str]] = []

    async def enqueue(
        self,
        name: str,
        payload: dict[str, Any] | None = None,
        *,
        key: str | None = None,
        delay: timedelta | None = None,
    ) -> str:
        self.enqueued.append((name, payload or {}, key or ""))
        return key or ""


class PricedScorer(FakeScorer):
    price_per_page = Decimal("1.00")


@pytest.fixture(autouse=True)
def store(app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> MemoryStore:
    memory = MemoryStore()
    app.state.object_store = memory
    monkeypatch.setattr(intake, "object_store_for", lambda _settings: memory)
    return memory


@pytest.fixture
def drawing(make_evaluation: MakeEvaluation) -> Evaluation:
    return make_evaluation("Drawing 2026", module=Module.DRAWING)


def _master(rows: list[tuple[str, str, str]]) -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.append(["NAME", "CLASS", "SCHOOL", "REG NO", "STATE"])
    for name, klass, reg_no in rows:
        sheet.append([name, klass, "ACHYUTA PUBLIC SCHOOL", reg_no, "TAMIL NADU"])
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


async def _setup(client: AsyncClient, contest: Evaluation) -> dict[str, Any]:
    response = await client.post(
        f"/api/evaluations/{contest.id}/master",
        params={"dry_run": "false"},
        files={"file": ("master.xlsx", _master(STUDENTS), "application/octet-stream")},
    )
    assert response.status_code == 200, response.text
    response = await client.post(f"/api/evaluations/{contest.id}/rubrics", json=PAPER)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _entry(engine: Engine, contest: Evaluation, reg_no: str, *, image: str) -> uuid.UUID:
    with SyncSession(engine) as db:
        student = db.scalar(
            select(Student).where(Student.evaluation_id == contest.id, Student.reg_no == reg_no)
        )
        assert student is not None
        batch = UploadBatch(
            evaluation_id=contest.id, filename="b.pdf", size_bytes=1, status=BatchStatus.DONE.value
        )
        db.add(batch)
        db.flush()
        entry = Entry(
            evaluation_id=contest.id,
            student_id=student.id,
            folder_id=student.folder_id,
            batch_id=batch.id,
        )
        db.add(entry)
        db.flush()
        db.add(
            Sheet(
                evaluation_id=contest.id,
                batch_id=batch.id,
                page_number=1,
                image_key=image,
                thumb_key=f"{image}.thumb",
                reading=Reading.MATCHED.value,
                reg_no=reg_no,
                student_id=student.id,
                entry_id=entry.id,
                joined_by="code",
            )
        )
        db.commit()
        return entry.id


async def _overview(client: AsyncClient, contest: Evaluation) -> dict[str, Any]:
    response = await client.get(f"/api/evaluations/{contest.id}/evaluate")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _run(client: AsyncClient, contest: Evaluation, kind: str = "pending") -> dict[str, Any]:
    response = await client.post(f"/api/evaluations/{contest.id}/evaluate", json={"kind": kind})
    assert response.status_code == 201, response.text
    return response.json()["data"]


async def _results(db: AsyncSession) -> int:
    return int(await db.scalar(select(func.count()).select_from(AiResult)) or 0)


@pytest.fixture
async def three(
    client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, sync_engine: Engine
) -> dict[str, uuid.UUID]:
    """Two Class I sheets to mark and one Class VII that sits no paper."""
    await signed_in_as(Role.ORGANISER)
    await _setup(client, drawing)
    return {
        "dhanish": _entry(sync_engine, drawing, "ADW1001", image="img/dhanish"),
        "nila": _entry(sync_engine, drawing, "ADW1002", image="img/nila"),
        "riya": _entry(sync_engine, drawing, "ADW1003", image="img/riya"),
    }


# ---------------------------------------------------------------- overview


class TestTheOverview:
    async def test_counts_what_is_waiting_and_quotes_it_first(
        self, client: AsyncClient, drawing: Evaluation, three: dict[str, uuid.UUID]
    ) -> None:
        found = await _overview(client, drawing)
        assert found["counts"] == {
            "entries": 3,
            "pending": 2,
            "scored": 0,
            "stale": 0,
            "no_paper": 1,
            "duplicate": 0,
            "waiting": 0,
        }
        assert found["inr_per_usd"] == "88"
        assert found["batch_size"] == 500
        assert found["pending"] == {
            "entries": 2,
            "sheets": 2,
            "cost_usd": "0",
            "next_batch": {"entries": 2, "sheets": 2, "cost_usd": "0"},
            "batches": 1,
        }
        assert found["unmarked_classes"] == ["Class VII"]
        assert found["stand_in"] is True
        assert found["runs"] == []

    async def test_a_viewer_can_read_it_but_not_start_a_run(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, three: Any
    ) -> None:
        await signed_in_as(Role.VIEWER)
        assert (await client.get(f"/api/evaluations/{drawing.id}/evaluate")).status_code == 200
        response = await client.post(f"/api/evaluations/{drawing.id}/evaluate", json={})
        assert response.status_code == 403

    async def test_an_evaluator_may_start_one(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, three: Any
    ) -> None:
        await signed_in_as(Role.EVALUATOR)
        assert (await _run(client, drawing))["scored"] == 2


# -------------------------------------------------------------------- runs


class TestRuns:
    async def test_marks_every_pending_submission(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: dict[str, uuid.UUID],
        db_session: AsyncSession,
    ) -> None:
        run = await _run(client, drawing)
        assert (run["status"], run["total"], run["scored"], run["failed"]) == ("done", 2, 2, 0)
        assert run["started_by"]
        assert await _results(db_session) == 2

        found = await _overview(client, drawing)
        assert (found["counts"]["pending"], found["counts"]["scored"]) == (0, 2)
        assert found["runs"][0]["id"] == run["id"]

    async def test_works_through_in_chunks(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
        settings: Settings,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(settings, "scoring_chunk", 1)
        run = await _run(client, drawing)
        assert (run["status"], run["scored"]) == ("done", 2)

    async def test_refuses_when_nothing_is_waiting(
        self, client: AsyncClient, drawing: Evaluation, three: Any
    ) -> None:
        await _run(client, drawing)
        response = await client.post(f"/api/evaluations/{drawing.id}/evaluate", json={})
        assert response.status_code == 409
        assert "nothing waiting" in response.json()["detail"]

    async def test_leaves_a_student_with_two_submissions_alone(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
        sync_engine: Engine,
    ) -> None:
        _entry(sync_engine, drawing, "ADW1002", image="img/nila-again")
        assert (await _overview(client, drawing))["counts"]["duplicate"] == 2
        assert (await _run(client, drawing))["scored"] == 1

    async def test_records_what_could_not_be_marked_and_tries_it_next_time(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
        sync_engine: Engine,
    ) -> None:
        _entry(sync_engine, drawing, "ADW1004", image="img/broken")
        run = await _run(client, drawing)
        assert (run["status"], run["scored"], run["failed"]) == ("done", 2, 1)
        assert run["failures"][0]["student"] == "ARUN P"
        assert "could not be read" in run["failures"][0]["error"]
        # Still waiting, so the next run picks it up.
        assert (await _overview(client, drawing))["counts"]["pending"] == 1

    async def test_re_evaluates_sheets_marked_on_an_earlier_version(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
        db_session: AsyncSession,
    ) -> None:
        await _run(client, drawing)
        paper = (await client.get(f"/api/evaluations/{drawing.id}/rubrics")).json()["data"][
            "papers"
        ][0]
        changed = {**PAPER, "criteria": [*PAPER["criteria"], {"name": "Neatness", "max": 1}]}  # type: ignore[list-item]
        response = await client.put(
            f"/api/evaluations/{drawing.id}/rubrics/{paper['id']}", json=changed
        )
        assert response.json()["data"]["new_version"] is True

        found = await _overview(client, drawing)
        assert (found["counts"]["stale"], found["stale"]["entries"]) == (2, 2)
        run = await _run(client, drawing, kind="stale")
        assert (run["kind"], run["scored"]) == ("stale", 2)
        # The old marks are kept beside the new.
        assert await _results(db_session) == 4
        assert (await _overview(client, drawing))["counts"]["stale"] == 0

    async def test_a_finalised_contest_is_not_marked(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        closed = make_evaluation("Old", module=Module.DRAWING, status=EvaluationStatus.FINALISED)
        response = await client.post(f"/api/evaluations/{closed.id}/evaluate", json={})
        assert response.status_code == 409


class TestASetupFailure:
    async def test_stops_the_run_and_says_why(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
        store: MemoryStore,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        def broken(_settings: Settings) -> MemoryStore:
            raise RuntimeError("no bucket")

        monkeypatch.setattr(intake, "object_store_for", broken)
        run = await _run(client, drawing)
        assert (run["status"], run["scored"]) == ("stopped", 0)
        assert "could not be set up" in run["stop_reason"]
        # Not stuck: the next run can start.
        monkeypatch.setattr(intake, "object_store_for", lambda _settings: store)
        assert (await _run(client, drawing))["status"] == "done"


class TestStopping:
    @pytest.fixture
    def held(self, app: FastAPI) -> HeldQueue:
        queue = HeldQueue()
        app.dependency_overrides[task_queue] = lambda: queue
        return queue

    async def test_one_run_at_a_time(
        self, client: AsyncClient, drawing: Evaluation, three: Any, held: HeldQueue
    ) -> None:
        run = await _run(client, drawing)
        assert (run["status"], run["scored"]) == ("running", 0)
        assert held.enqueued[0][0] == "score_run"
        response = await client.post(f"/api/evaluations/{drawing.id}/evaluate", json={})
        assert response.status_code == 409

    async def test_a_run_that_stops_moving_says_so(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
        held: HeldQueue,
        db_session: AsyncSession,
        settings: Settings,
    ) -> None:
        """The job behind it died: the bar would sit still and look busy."""
        run = await _run(client, drawing)
        assert run["stalled"] is False

        await db_session.execute(
            update(ScoringRun)
            .where(ScoringRun.id == uuid.UUID(run["id"]))
            .values(updated_at=func.now() - timedelta(seconds=settings.scoring_stall_s + 60))
        )
        await db_session.commit()

        found = (await client.get(f"/api/evaluations/{drawing.id}/runs/{run['id']}")).json()
        assert found["data"]["stalled"] is True
        assert found["data"]["status"] == "running"

        # Stopped, it is no longer stalled -- it is stopped, and says by whom.
        stopped = await client.post(f"/api/evaluations/{drawing.id}/runs/{run['id']}/stop")
        assert stopped.json()["data"]["stalled"] is False

    async def test_a_stopped_run_marks_nothing_more(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
        held: HeldQueue,
        db_session: AsyncSession,
        settings: Settings,
    ) -> None:
        run = await _run(client, drawing)
        response = await client.post(f"/api/evaluations/{drawing.id}/runs/{run['id']}/stop")
        assert response.status_code == 200
        assert response.json()["data"]["status"] == "stopped"
        assert response.json()["data"]["stop_reason"].startswith("Stopped by")

        # The task Cloud Tasks would deliver next finds the run stopped.
        _, payload, _ = held.enqueued[0]
        await runs.score_run(db_session, payload, settings)
        assert await _results(db_session) == 0
        # And a new run can start.
        assert (await _run(client, drawing))["status"] == "running"

    async def test_stops_itself_at_the_spend_cap(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
        settings: Settings,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(runs, "build_scorer", lambda _settings: PricedScorer())
        monkeypatch.setattr(settings, "scoring_run_cap_usd", Decimal("1.50"))
        run = await _run(client, drawing)
        assert (run["status"], run["scored"]) == ("stopped", 1)
        assert Decimal(run["cost_usd"]) == Decimal("1")
        assert "spend cap" in run["stop_reason"]


# ---------------------------------------------------------------- batches


class TestBatches:
    async def test_quotes_the_next_batch_and_marks_only_that(
        self,
        app: FastAPI,
        client: AsyncClient,
        drawing: Evaluation,
        three: dict[str, uuid.UUID],
        db_session: AsyncSession,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        from extraschool_api.routers import evaluate as evaluate_router

        monkeypatch.setattr(runs, "BATCH_SIZES", (1, 100))
        monkeypatch.setattr(runs, "build_scorer", lambda _settings: PricedScorer())
        app.dependency_overrides[evaluate_router.scorer] = PricedScorer
        url = f"/api/evaluations/{drawing.id}/evaluate"
        try:
            found = (await client.get(url, params={"batch": 1})).json()["data"]
            assert found["batch_size"] == 1
            pending = found["pending"]
            assert (pending["entries"], pending["batches"]) == (2, 2)
            assert Decimal(pending["cost_usd"]) == Decimal("2")
            assert pending["next_batch"]["entries"] == 1
            assert Decimal(pending["next_batch"]["cost_usd"]) == Decimal("1")

            marked = []
            for _ in range(2):
                response = await client.post(url, json={"batch_size": 1})
                assert response.status_code == 201, response.text
                run = response.json()["data"]
                assert (run["total"], run["sheets"], run["scored"]) == (1, 1, 1)
                assert Decimal(run["quoted_usd"]) == Decimal(run["cost_usd"]) == Decimal("1")
                marked.append(
                    await db_session.scalar(
                        select(AiResult.entry_id).order_by(AiResult.created_at.desc()).limit(1)
                    )
                )
            # Oldest upload first, one batch per press.
            assert marked == [three["dhanish"], three["nila"]]
            assert (await client.post(url, json={"batch_size": 1})).status_code == 409
        finally:
            app.dependency_overrides.pop(evaluate_router.scorer, None)

    async def test_a_batch_is_one_of_the_sizes_offered(
        self, client: AsyncClient, drawing: Evaluation, three: Any
    ) -> None:
        url = f"/api/evaluations/{drawing.id}/evaluate"
        assert (await client.get(url, params={"batch": 7})).status_code == 422
        assert (await client.post(url, json={"batch_size": 7})).status_code == 422


# ------------------------------------------------------- check a student


class TestOneSubmission:
    async def test_marks_one_now_and_only_once(
        self, client: AsyncClient, drawing: Evaluation, three: dict[str, uuid.UUID]
    ) -> None:
        url = f"/api/evaluations/{drawing.id}/entries/{three['dhanish']}/evaluate"
        first = (await client.post(url)).json()["data"]
        assert first["new"] is True
        again = (await client.post(url)).json()["data"]
        assert (again["new"], again["total"]) == (False, first["total"])

    async def test_says_why_one_cannot_be_marked(
        self, client: AsyncClient, drawing: Evaluation, three: dict[str, uuid.UUID]
    ) -> None:
        response = await client.post(
            f"/api/evaluations/{drawing.id}/entries/{three['riya']}/evaluate"
        )
        assert response.status_code == 409
        assert response.json()["detail"].startswith("No paper is set for")

    async def test_finds_a_student_and_their_marks(
        self, client: AsyncClient, drawing: Evaluation, three: dict[str, uuid.UUID]
    ) -> None:
        await client.post(f"/api/evaluations/{drawing.id}/entries/{three['dhanish']}/evaluate")
        response = await client.get(
            f"/api/evaluations/{drawing.id}/evaluate/entries", params={"q": "dhan"}
        )
        body = response.json()
        assert body["meta"]["total"] == 1
        row = body["data"][0]
        assert (row["student"], row["state"], row["paper"], row["out_of"]) == (
            "DHANISH A",
            "scored",
            "Classes I-III",
            4,
        )
        assert Decimal(row["total"]) <= 4
        assert row["marked_version"] == 1

        pending = await client.get(
            f"/api/evaluations/{drawing.id}/evaluate/entries", params={"state": "pending"}
        )
        assert [r["student"] for r in pending.json()["data"]] == ["NILA S"]


# ------------------------------------------------------- check a student


async def _list(client: AsyncClient, contest: Evaluation, **params: Any) -> dict[str, Any]:
    response = await client.get(f"/api/evaluations/{contest.id}/evaluate/entries", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _names(body: dict[str, Any]) -> list[str]:
    return [row["student"] for row in body["data"]]


class TestCheckAStudent:
    async def test_a_running_batch_shows_as_waiting(
        self, client: AsyncClient, app: FastAPI, drawing: Evaluation, three: Any
    ) -> None:
        app.dependency_overrides[task_queue] = HeldQueue
        await _run(client, drawing)
        found = await _overview(client, drawing)
        assert (found["counts"]["pending"], found["counts"]["waiting"]) == (0, 2)
        assert _names(await _list(client, drawing, state="waiting")) == ["DHANISH A", "NILA S"]
        assert _names(await _list(client, drawing, state="pending")) == []

    async def test_filters_sorts_and_pages(
        self, client: AsyncClient, drawing: Evaluation, three: dict[str, uuid.UUID]
    ) -> None:
        await client.post(f"/api/evaluations/{drawing.id}/entries/{three['nila']}/evaluate")
        options = (await client.get(f"/api/evaluations/{drawing.id}/evaluate/options")).json()[
            "data"
        ]
        assert [s["name"] for s in options["sections"]] == ["Classes I-III"]
        assert options["regions"] == ["TAMIL NADU"]
        assert options["schools"] == ["ACHYUTA PUBLIC SCHOOL"]

        section = options["sections"][0]["rubric_id"]
        assert _names(await _list(client, drawing, section=section)) == ["DHANISH A", "NILA S"]
        assert _names(await _list(client, drawing, sort="name_desc")) == [
            "RIYA K",
            "NILA S",
            "DHANISH A",
        ]
        # Marked first, highest first; the unmarked after, by name.
        assert _names(await _list(client, drawing, sort="marks_desc"))[0] == "NILA S"
        # Class order is section order; the state goes the way a sheet does.
        assert _names(await _list(client, drawing, sort="section_desc"))[0] == "RIYA K"
        assert _names(await _list(client, drawing, sort="state")) == [
            "DHANISH A",
            "NILA S",
            "RIYA K",
        ]
        assert _names(await _list(client, drawing, sort="state_desc"))[0] == "RIYA K"
        assert _names(await _list(client, drawing, region="KERALA")) == []
        assert _names(await _list(client, drawing, q="achyuta"))[:1] == ["DHANISH A"]
        paged = await _list(client, drawing, page_size=2, page=2)
        assert (_names(paged), paged["meta"]["total"], paged["meta"]["has_more"]) == (
            ["RIYA K"],
            3,
            False,
        )


class TestRemovingMarks:
    async def _remove(self, client: AsyncClient, contest: Evaluation, ids: list[uuid.UUID]) -> Any:
        return await client.post(
            f"/api/evaluations/{contest.id}/evaluate/remove",
            json={"entry_ids": [str(i) for i in ids]},
        )

    async def test_puts_them_back_to_pending_and_notes_it(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: dict[str, uuid.UUID],
        db_session: AsyncSession,
    ) -> None:
        await _run(client, drawing)
        response = await self._remove(client, drawing, [three["dhanish"], three["riya"]])
        assert response.status_code == 200, response.text
        assert response.json()["data"]["count"] == 1
        assert await _results(db_session) == 1
        assert _names(await _list(client, drawing, state="pending")) == ["DHANISH A"]

        line = await db_session.scalar(select(AuditLine).where(AuditLine.action == "marks.removed"))
        assert line is not None
        assert (line.target, line.detail["submissions"]) == ("DHANISH A (ADW1001)", 1)

    async def test_a_viewer_may_not(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        three: dict[str, uuid.UUID],
    ) -> None:
        await _run(client, drawing)
        await signed_in_as(Role.VIEWER)
        assert (await self._remove(client, drawing, [three["nila"]])).status_code == 403

    async def test_refused_while_a_run_is_going(
        self, client: AsyncClient, app: FastAPI, drawing: Evaluation, three: Any
    ) -> None:
        app.dependency_overrides[task_queue] = HeldQueue
        await _run(client, drawing)
        response = await self._remove(client, drawing, [three["nila"]])
        assert response.status_code == 409

    async def test_refused_once_a_person_has_checked_it(
        self, client: AsyncClient, drawing: Evaluation, three: dict[str, uuid.UUID]
    ) -> None:
        await _run(client, drawing)
        review = await client.get(
            f"/api/evaluations/{drawing.id}/human-check/entries/{three['nila']}"
        )
        result_id = review.json()["data"]["ai_result_id"]
        accepted = await client.post(
            f"/api/evaluations/{drawing.id}/entries/{three['nila']}/accept",
            json={"ai_result_id": result_id},
        )
        assert accepted.status_code == 200, accepted.text
        response = await self._remove(client, drawing, [three["nila"]])
        assert response.status_code == 409
        assert "NILA S was checked" in response.json()["detail"]

    async def test_another_contests_submission_is_not_found(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: Any,
    ) -> None:
        response = await self._remove(client, drawing, [uuid.uuid4()])
        assert response.status_code == 404


# ------------------------------------------------------------ re-evaluating


async def _accept(client: AsyncClient, contest: Evaluation, entry_id: uuid.UUID) -> None:
    review = await client.get(f"/api/evaluations/{contest.id}/human-check/entries/{entry_id}")
    accepted = await client.post(
        f"/api/evaluations/{contest.id}/entries/{entry_id}/accept",
        json={"ai_result_id": review.json()["data"]["ai_result_id"]},
    )
    assert accepted.status_code == 200, accepted.text


async def _marks(db: AsyncSession, entry_id: uuid.UUID) -> list[tuple[uuid.UUID, str | None]]:
    rows = await db.execute(select(AiResult.id, AiResult.note).where(AiResult.entry_id == entry_id))
    return [(row.id, row.note) for row in rows]


class TestReEvaluating:
    """Marked sheets sent to the AI again, under the strict instructions."""

    @pytest.fixture(autouse=True)
    def priced(self, app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> Any:
        from extraschool_api.routers import evaluate as evaluate_router

        monkeypatch.setattr(runs, "build_scorer", lambda _settings: PricedScorer())
        app.dependency_overrides[evaluate_router.scorer] = PricedScorer
        yield
        app.dependency_overrides.pop(evaluate_router.scorer, None)

    async def test_marks_one_again_strictly_and_puts_it_on_the_bill(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: dict[str, uuid.UUID],
        db_session: AsyncSession,
    ) -> None:
        await _run(client, drawing)
        [(before, _note)] = await _marks(db_session, three["nila"])

        response = await client.post(
            f"/api/evaluations/{drawing.id}/entries/{three['nila']}/revaluate"
        )
        assert response.status_code == 200, response.text
        assert response.json()["data"]["new"] is True
        [(after, note)] = await _marks(db_session, three["nila"])
        assert after != before
        assert note is not None and note.endswith("Re-evaluated strictly.")

        found = await _overview(client, drawing)
        # Two sheets in the run, one from the row, at $1 a page.
        assert Decimal(found["spent_usd"]) == Decimal("3")
        # The one from its row is on the bill, not in the list of runs.
        assert [run["kind"] for run in found["runs"]] == ["pending"]
        line = await db_session.scalar(
            select(AuditLine).where(AuditLine.action == "marks.revaluated")
        )
        assert line is not None and line.target == "NILA S (ADW1002)"

    async def test_refuses_a_sheet_not_marked_or_already_checked(
        self, client: AsyncClient, drawing: Evaluation, three: dict[str, uuid.UUID]
    ) -> None:
        url = f"/api/evaluations/{drawing.id}/entries/{{}}/revaluate"
        response = await client.post(url.format(three["dhanish"]))
        assert response.status_code == 409
        assert "not marked yet" in response.json()["detail"]

        await _run(client, drawing)
        await _accept(client, drawing, three["nila"])
        response = await client.post(url.format(three["nila"]))
        assert response.status_code == 409
        assert "NILA S was checked" in response.json()["detail"]
        bulk = await client.post(
            f"/api/evaluations/{drawing.id}/evaluate/revaluate",
            json={"entry_ids": [str(three["dhanish"]), str(three["nila"])]},
        )
        assert bulk.status_code == 409

    async def test_re_evaluates_the_chosen_as_a_run(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        three: dict[str, uuid.UUID],
        db_session: AsyncSession,
    ) -> None:
        await _run(client, drawing)
        response = await client.post(
            f"/api/evaluations/{drawing.id}/evaluate/revaluate",
            json={"entry_ids": [str(three["dhanish"]), str(three["nila"])]},
        )
        assert response.status_code == 201, response.text
        run = response.json()["data"]
        assert (run["kind"], run["total"], run["scored"]) == ("revaluate", 2, 2)
        for who in ("dhanish", "nila"):
            [(_id, note)] = await _marks(db_session, three[who])
            assert note is not None and note.endswith("Re-evaluated strictly.")
        found = await _overview(client, drawing)
        assert [r["kind"] for r in found["runs"]] == ["revaluate", "pending"]
        assert Decimal(found["spent_usd"]) == Decimal("4")

    async def test_a_sheet_checked_while_it_waits_keeps_its_marks(
        self,
        client: AsyncClient,
        app: FastAPI,
        drawing: Evaluation,
        three: dict[str, uuid.UUID],
        db_session: AsyncSession,
        settings: Settings,
    ) -> None:
        await _run(client, drawing)
        [(before, _note)] = await _marks(db_session, three["nila"])
        app.dependency_overrides[task_queue] = HeldQueue
        response = await client.post(
            f"/api/evaluations/{drawing.id}/evaluate/revaluate",
            json={"entry_ids": [str(three["nila"])]},
        )
        assert response.status_code == 201, response.text
        # A person decides on it before the run gets to it.
        await _accept(client, drawing, three["nila"])

        await runs.score_run(db_session, {"run_id": response.json()["data"]["id"]}, settings)
        assert await _marks(db_session, three["nila"]) == [(before, _note)]
        run = await db_session.get(ScoringRun, uuid.UUID(response.json()["data"]["id"]))
        assert run is not None
        await db_session.refresh(run)
        assert (run.scored, run.failed, run.status) == (0, 1, "done")

    async def test_a_run_is_not_started_as_a_re_evaluation(
        self, client: AsyncClient, drawing: Evaluation, three: Any
    ) -> None:
        for kind in ("revaluate", "one"):
            response = await client.post(
                f"/api/evaluations/{drawing.id}/evaluate", json={"kind": kind}
            )
            assert response.status_code == 422, kind


class TestSpend:
    async def test_the_overview_and_evaluate_say_what_was_spent_and_what_is_left(
        self,
        client: AsyncClient,
        app: FastAPI,
        drawing: Evaluation,
        three: dict[str, uuid.UUID],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        from extraschool_api.routers import evaluate as evaluate_router

        monkeypatch.setattr(runs, "build_scorer", lambda _settings: PricedScorer())
        app.dependency_overrides[evaluate_router.scorer] = PricedScorer
        try:
            dashboard = f"/api/evaluations/{drawing.id}/overview"
            spend = (await client.get(dashboard)).json()["data"]["spend"]
            assert Decimal(spend["spent_usd"]) == 0
            # Riya's class sits no paper, so only two are left to mark.
            assert (spend["to_mark"]["entries"], Decimal(spend["to_mark"]["cost_usd"])) == (
                2,
                Decimal("2"),
            )
            await _run(client, drawing)
            spend = (await client.get(dashboard)).json()["data"]["spend"]
            assert Decimal(spend["spent_usd"]) == Decimal("2")
            assert spend["to_mark"]["entries"] == 0
            found = await _overview(client, drawing)
            assert Decimal(found["spent_usd"]) == Decimal("2")
            assert found["to_mark"]["entries"] == 0
            assert Decimal(found["page_usd"]) == Decimal("1")
        finally:
            app.dependency_overrides.pop(evaluate_router.scorer, None)
