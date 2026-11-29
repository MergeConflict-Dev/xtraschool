"""The Overview's numbers (PT-037).

Students come in through the real master import and a sheet through the
real per-student upload, so the figures are read off the same rows every
other step keeps.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from io import BytesIO
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, Module
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import labels
from extraschool_api.services.storage import SignedUrl

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

SCHOOL = "ACHYUTA PUBLIC SCHOOL, DINDIGUL"
STUDENTS = [
    ("DHANISH A", "I - A1", "ADW1001"),
    ("NILA S", "I - A1", "ADW1002"),
    ("RIYA K", "LKG A1", "ADW1003"),
]


@dataclass
class MemoryStore:
    objects: dict[str, bytes] = field(default_factory=dict)

    def upload_url(self, key: str, *, content_type: str) -> SignedUrl:
        return SignedUrl(
            url=key, expires_at=datetime.now(UTC) + timedelta(minutes=5), required_headers={}
        )

    def download_url(self, key: str, *, download_as: str | None = None) -> SignedUrl:
        return SignedUrl(url=key, expires_at=datetime.now(UTC), required_headers={})

    def size(self, key: str) -> int | None:
        return len(self.objects[key]) if key in self.objects else None

    def read(self, key: str) -> bytes:
        return self.objects[key]

    def write(self, key: str, data: bytes, *, content_type: str) -> None:
        self.objects[key] = data


@pytest.fixture
def store(app: FastAPI) -> MemoryStore:
    memory = MemoryStore()
    app.state.object_store = memory
    return memory


def _master() -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.append(["NAME", "CLASS", "SCHOOL", "REG NO", "COORDINATOR", "STATE"])
    for name, klass, reg_no in STUDENTS:
        sheet.append([name, klass, SCHOOL, reg_no, "ARUNA DEVI", "TAMIL NADU"])
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


def _labelled_sheet(engine: Engine, contest_id: uuid.UUID, reg_no: str) -> tuple[uuid.UUID, bytes]:
    with SyncSession(engine) as db:
        student = db.execute(
            select(Student).where(Student.evaluation_id == contest_id, Student.reg_no == reg_no)
        ).scalar_one()
        pdf, _ = labels.render([student], guides=True)
        return student.id, pdf


async def _contest(
    client: AsyncClient,
    signed_in_as: SignIn,
    make_evaluation: MakeEvaluation,
    engine: Engine,
    role: Role = Role.ADMIN,
) -> Evaluation:
    """Three students in two classes; one has sent a sheet."""
    contest = make_evaluation("Drawing 2026", module=Module.DRAWING)
    await signed_in_as(role)
    response = await client.post(
        f"/api/evaluations/{contest.id}/master",
        files={"file": ("master.xlsx", _master(), "application/octet-stream")},
    )
    assert response.status_code == 200, response.text
    student_id, pdf = _labelled_sheet(engine, contest.id, "ADW1002")
    sent = await client.post(
        f"/api/evaluations/{contest.id}/students/{student_id}/sheets",
        files={"file": ("nila.pdf", pdf, "application/pdf")},
    )
    assert sent.status_code == 200, sent.text
    assert sent.json()["data"]["saved"] is True
    return contest


class TestTheOverview:
    async def test_figures_progress_by_class_and_what_needs_attention(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation, sync_engine)

        response = await client.get(f"/api/evaluations/{contest.id}/overview")
        assert response.status_code == 200, response.text
        body: dict[str, Any] = response.json()["data"]
        assert (body["students"], body["received"], body["marked"], body["checked"]) == (
            3,
            1,
            0,
            0,
        )
        # Class order, not alphabetical: LKG before Class I.
        assert [(c["label"], c["students"], c["received"]) for c in body["by_class"]] == [
            ("LKG", 1, 0),
            ("Class I", 2, 1),
        ]
        attention = body["attention"]
        assert attention["missing"] == 2
        assert attention["duplicates"] == 0
        # No papers were set up, so the one submission has none to be marked on.
        assert attention["no_paper"] == 1
        assert body["rule"]["top_n"] >= 0

    async def test_recent_activity_is_the_audit_log_for_an_admin(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation, sync_engine)

        recent = (await client.get(f"/api/evaluations/{contest.id}/overview")).json()["data"][
            "recent"
        ]
        assert [line["action"] for line in recent] == ["sheets.uploaded", "master.uploaded"]
        assert recent[0]["target"] == "NILA S (ADW1002)"
        assert recent[0]["what"] == "Student's sheets uploaded"

    async def test_others_see_the_numbers_but_not_who_did_what(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(
            client, signed_in_as, make_evaluation, sync_engine, role=Role.ORGANISER
        )
        body = (await client.get(f"/api/evaluations/{contest.id}/overview")).json()["data"]
        assert body["students"] == 3
        assert body["recent"] is None
