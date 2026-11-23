"""Question papers, rubric versions and the stand-in scorer (PT-017, PT-019).

Students come in through the real master import; submissions are written
straight to the database in the shape the reader leaves them in.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from decimal import Decimal
from io import BytesIO
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import Engine, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import BatchStatus, Entry, Reading, Sheet, UploadBatch
from extraschool_api.models.rubric import AiResult
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import scoring
from extraschool_api.services.scorer import (
    CriterionAsk,
    FakeScorer,
    PageImage,
    ScoreContext,
    ScorerReplyInvalid,
    check_reply,
)
from extraschool_api.services.storage import SignedUrl

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

STUDENTS = [
    ("DHANISH A", "I - A1", "ADW1001"),
    ("NILA S", "I - A1", "ADW1002"),
    ("RIYA K", "VII - B", "ADW1003"),
    ("ARUN P", "UKG A1", "ADW1004"),
]

PAPER = {
    "name": "Classes I-III",
    "classes": [1, 2, 3],
    "criteria": [
        {"name": "Proper tracing and joining", "max": 2},
        {"name": "Colouring without leaving gaps", "max": 2, "guide": "No white patches."},
    ],
}


class MemoryStore:
    def __init__(self) -> None:
        self.blobs: dict[str, bytes] = {}

    def upload_url(self, key: str, *, content_type: str) -> SignedUrl:
        raise NotImplementedError

    def download_url(self, key: str, *, download_as: str | None = None) -> SignedUrl:
        raise NotImplementedError

    def size(self, key: str) -> int | None:
        return len(self.blobs[key]) if key in self.blobs else None

    def read(self, key: str) -> bytes:
        return self.blobs.get(key, key.encode())

    def write(self, key: str, data: bytes, *, content_type: str) -> None:
        self.blobs[key] = data


def _master(rows: list[tuple[str, str, str]]) -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.append(["NAME", "CLASS", "SCHOOL", "REG NO", "STATE"])
    for name, klass, reg_no in rows:
        sheet.append([name, klass, "ACHYUTA PUBLIC SCHOOL", reg_no, "TAMIL NADU"])
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


async def _import(client: AsyncClient, contest: Evaluation) -> None:
    response = await client.post(
        f"/api/evaluations/{contest.id}/master",
        params={"dry_run": "false"},
        files={"file": ("master.xlsx", _master(STUDENTS), "application/octet-stream")},
    )
    assert response.status_code == 200, response.text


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


@pytest.fixture
def drawing(make_evaluation: MakeEvaluation) -> Evaluation:
    return make_evaluation("Drawing 2026", module=Module.DRAWING)


async def _papers(client: AsyncClient, contest: Evaluation) -> dict[str, Any]:
    response = await client.get(f"/api/evaluations/{contest.id}/rubrics")
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _add(client: AsyncClient, contest: Evaluation, paper: dict[str, Any]) -> dict[str, Any]:
    response = await client.post(f"/api/evaluations/{contest.id}/rubrics", json=paper)
    assert response.status_code == 201, response.text
    return response.json()["data"]


# ------------------------------------------------------------------ papers


class TestTheStandardPapers:
    async def test_a_new_drawing_contest_offers_them(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        body = await _papers(client, drawing)
        assert body["papers"] == []
        assert body["can_load_standard"] is True
        labels = [c["label"] for c in body["classes"]]
        assert labels[:3] == ["LKG", "UKG", "Class I"]
        assert labels[-1] == "Class XII"

    async def test_loading_makes_one_paper_per_group_of_classes(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        response = await client.post(f"/api/evaluations/{drawing.id}/rubrics/standard")
        assert response.status_code == 200, response.text
        body = response.json()["data"]

        papers = {p["name"]: p for p in body["papers"]}
        assert len(papers) == 7
        assert [p["total"] for p in body["papers"]] == [10, 10, 10, 10, 10, 15, 15]
        water = papers["Classes VII-VIII · Water colour"]
        assert water["classes"] == [7, 8]
        assert water["criteria"][0] == {
            "key": "use_only_watercolours",
            "name": "Use only watercolours",
            "max": 3,
            "guide": "",
        }
        assert all(c["paper_id"] for c in body["classes"])
        assert body["can_load_standard"] is False

        again = await client.post(f"/api/evaluations/{drawing.id}/rubrics/standard")
        assert again.status_code == 409

    async def test_handwriting_has_none_yet(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        handwriting = make_evaluation()
        assert (await _papers(client, handwriting))["can_load_standard"] is False
        refused = await client.post(f"/api/evaluations/{handwriting.id}/rubrics/standard")
        assert refused.status_code == 409


class TestAPaper:
    async def test_counts_the_students_who_sit_it(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        await _import(client, drawing)
        paper = await _add(client, drawing, PAPER)
        assert (paper["version"], paper["total"], paper["students"]) == (1, 4, 2)
        assert paper["class_labels"] == ["Class I", "Class II", "Class III"]

        classes = {c["label"]: c for c in (await _papers(client, drawing))["classes"]}
        assert classes["Class I"] == {
            "key": 1,
            "label": "Class I",
            "students": 2,
            "paper_id": paper["id"],
        }
        assert classes["UKG"]["paper_id"] is None

    async def test_a_class_sits_one_paper(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        await _add(client, drawing, PAPER)
        clash = await client.post(
            f"/api/evaluations/{drawing.id}/rubrics",
            json={**PAPER, "name": "Another", "classes": [3, 4]},
        )
        assert clash.status_code == 422
        assert "Class III already sits" in clash.json()["detail"]

    @pytest.mark.parametrize(
        ("change", "says"),
        [
            ({"name": "  "}, "needs a name"),
            ({"classes": []}, "Choose the classes"),
            ({"classes": [13]}, "not a class"),
            ({"criteria": []}, "at least one criterion"),
            (
                {"criteria": [{"name": "Neat", "max": 2}, {"name": "neat ", "max": 1}]},
                "twice",
            ),
        ],
    )
    async def test_refuses_what_cannot_be_marked(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        change: dict[str, Any],
        says: str,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        response = await client.post(
            f"/api/evaluations/{drawing.id}/rubrics", json={**PAPER, **change}
        )
        assert response.status_code == 422
        assert says in response.json()["detail"]

    async def test_a_viewer_can_read_but_not_change(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation
    ) -> None:
        await signed_in_as(Role.VIEWER)
        assert (await client.get(f"/api/evaluations/{drawing.id}/rubrics")).status_code == 200
        refused = await client.post(f"/api/evaluations/{drawing.id}/rubrics", json=PAPER)
        assert refused.status_code == 403

    async def test_an_evaluator_cannot_change_how_it_is_marked(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation
    ) -> None:
        await signed_in_as(Role.EVALUATOR)
        refused = await client.post(f"/api/evaluations/{drawing.id}/rubrics", json=PAPER)
        assert refused.status_code == 403

    async def test_a_finalised_contest_is_not_changed(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        done = make_evaluation("Old", module=Module.DRAWING, status=EvaluationStatus.FINALISED)
        refused = await client.post(f"/api/evaluations/{done.id}/rubrics", json=PAPER)
        assert refused.status_code == 409


# ------------------------------------------------------------------ versions


async def _score(db: AsyncSession, store: MemoryStore, entry_id: uuid.UUID) -> scoring.Scored:
    scored = await scoring.score_entry(db, store, FakeScorer(), entry_id)
    await db.commit()
    return scored


class TestVersions:
    async def test_editing_before_anything_is_marked_keeps_version_one(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        paper = await _add(client, drawing, PAPER)
        changed = {**PAPER, "criteria": [*PAPER["criteria"], {"name": "Neatness", "max": 1}]}

        saved = (
            await client.put(f"/api/evaluations/{drawing.id}/rubrics/{paper['id']}", json=changed)
        ).json()["data"]
        assert saved["new_version"] is False
        assert (saved["paper"]["version"], saved["paper"]["total"]) == (1, 5)

    async def test_a_change_after_marking_makes_a_new_version_and_stale_sheets(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        sync_engine: Engine,
        db_session: AsyncSession,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        await _import(client, drawing)
        paper = await _add(client, drawing, PAPER)
        entry = _entry(sync_engine, drawing, "ADW1001", image="img/1")
        await _score(db_session, MemoryStore(), entry)

        before = (await _papers(client, drawing))["papers"][0]
        assert (before["scored"], before["stale"]) == (1, 0)

        url = f"/api/evaluations/{drawing.id}/rubrics/{paper['id']}"
        renamed = (await client.put(url, json={**PAPER, "name": "Classes 1-3"})).json()["data"]
        assert renamed["new_version"] is False, "a name is not how sheets are marked"

        changed = {**PAPER, "criteria": [{"name": "Proper tracing and joining", "max": 3}]}
        saved = (await client.put(url, json=changed)).json()["data"]
        assert saved["new_version"] is True
        assert (saved["paper"]["version"], saved["paper"]["scored"]) == (2, 0)
        assert saved["paper"]["stale"] == 1

        versions = (await client.get(f"{url}/versions")).json()["data"]
        assert [(v["version"], v["total"], v["scored"]) for v in versions] == [
            (2, 3, 0),
            (1, 4, 1),
        ]

    async def test_a_paper_with_marks_cannot_be_removed(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        sync_engine: Engine,
        db_session: AsyncSession,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        await _import(client, drawing)
        marked = await _add(client, drawing, PAPER)
        unused = await _add(client, drawing, {**PAPER, "name": "Class VII", "classes": [7]})
        await _score(db_session, MemoryStore(), _entry(sync_engine, drawing, "ADW1001", image="a"))

        base = f"/api/evaluations/{drawing.id}/rubrics"
        assert (await client.delete(f"{base}/{marked['id']}")).status_code == 409
        assert (await client.delete(f"{base}/{unused['id']}")).status_code == 200
        assert [p["name"] for p in (await _papers(client, drawing))["papers"]] == [PAPER["name"]]


# ------------------------------------------------------------------ scoring


class TestScoring:
    async def test_marks_a_submission_on_its_class_paper(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        sync_engine: Engine,
        db_session: AsyncSession,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        await _import(client, drawing)
        await client.post(f"/api/evaluations/{drawing.id}/rubrics/standard")
        entry = _entry(sync_engine, drawing, "ADW1003", image="img/riya")

        result = (await _score(db_session, MemoryStore(), entry)).result
        assert set(result.marks) == {
            "use_only_watercolours",
            "no_markers_or_sketch_pens",
            "proper_use_of_colours",
            "neat_drawing_and_painting",
            "proper_blending_of_colours",
        }
        marks = [Decimal(m["mark"]) for m in result.marks.values()]
        assert all(Decimal(0) <= m <= Decimal(3) for m in marks)
        assert result.total == sum(marks)
        assert (result.provider, result.model) == ("fake", "fake-v1")

    async def test_marking_twice_on_one_version_marks_once(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        sync_engine: Engine,
        db_session: AsyncSession,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        await _import(client, drawing)
        await _add(client, drawing, PAPER)
        entry = _entry(sync_engine, drawing, "ADW1001", image="img/same")
        store = MemoryStore()

        first = await _score(db_session, store, entry)
        second = await _score(db_session, store, entry)
        assert (first.new, second.new) == (True, False)
        assert second.result.id == first.result.id
        count = len((await db_session.scalars(select(AiResult))).all())
        assert count == 1

    async def test_the_same_sheet_gets_the_same_stand_in_marks(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        sync_engine: Engine,
        db_session: AsyncSession,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        await _import(client, drawing)
        await _add(client, drawing, PAPER)
        store = MemoryStore()
        store.blobs["one"] = store.blobs["two"] = b"the same scan"
        a = await _score(db_session, store, _entry(sync_engine, drawing, "ADW1001", image="one"))
        b = await _score(db_session, store, _entry(sync_engine, drawing, "ADW1002", image="two"))
        assert a.result.marks == b.result.marks

    async def test_a_class_on_no_paper_says_so(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        sync_engine: Engine,
        db_session: AsyncSession,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        await _import(client, drawing)
        await _add(client, drawing, PAPER)
        entry = _entry(sync_engine, drawing, "ADW1004", image="ukg")
        with pytest.raises(scoring.CannotScore, match="No paper is set for UKG A1"):
            await scoring.score_entry(db_session, MemoryStore(), FakeScorer(), entry)


class TestTheReplyCheck:
    CRITERIA = (CriterionAsk("neat", "Neatness", 2, ""), CriterionAsk("gaps", "No gaps", 3, ""))

    def _reply(self, **change: Any) -> dict[str, Any]:
        return {
            "marks": [
                {"key": "neat", "mark": 2, "reason": ""},
                {"key": "gaps", "mark": 1.5, "reason": ""},
            ],
            "note": "",
            "confidence": 0.9,
            **change,
        }

    def test_a_good_reply_passes(self) -> None:
        assert len(check_reply(self._reply(), self.CRITERIA).marks) == 2

    @pytest.mark.parametrize(
        "change",
        [
            {"marks": [{"key": "neat", "mark": 2.5}, {"key": "gaps", "mark": 1}]},
            {"marks": [{"key": "neat", "mark": 2}]},
            {
                "marks": [
                    {"key": "neat", "mark": 2},
                    {"key": "gaps", "mark": 1},
                    {"key": "x", "mark": 0},
                ]
            },
            {"marks": [{"key": "neat", "mark": -1}, {"key": "gaps", "mark": 1}]},
            {"confidence": 2},
            {"flags": ["made_up_flag"]},
            {"surprise": True},
        ],
    )
    def test_a_bad_reply_is_refused(self, change: dict[str, Any]) -> None:
        with pytest.raises(ScorerReplyInvalid):
            check_reply(self._reply(**change), self.CRITERIA)

    def test_the_stand_in_always_passes_its_own_check(self) -> None:
        context = ScoreContext("drawing", "Class IV", "IV - A", None)
        for n in range(50):
            raw = FakeScorer().score(
                [PageImage(bytes([n]) * 9, "image/jpeg")], self.CRITERIA, context
            )
            check_reply(raw, self.CRITERIA)
