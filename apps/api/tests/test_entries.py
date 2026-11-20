"""Entries and loose pages (PT-013).

The students come in through the real master import; the batches, entries
and sheets are written straight to the database in the shapes the reader
leaves them in. The reader has its own tests (test_intake); these are about
what a person does with its output.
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
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import BatchStatus, Entry, Reading, Sheet, UploadBatch
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services.storage import SignedUrl

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

STUDENTS = [
    ("DHANISH A", "I - A1", "ADW1001", "ACHYUTA PUBLIC SCHOOL"),
    ("NILA S", "I - A1", "ADW1002", "ACHYUTA PUBLIC SCHOOL"),
    ("RIYA K", "II - A1", "ADW1003", "KENDRIYA VIDYALAYA"),
]


@dataclass
class MemoryStore:
    objects: dict[str, bytes] = field(default_factory=dict)

    def upload_url(self, key: str, *, content_type: str) -> SignedUrl:
        return SignedUrl(url=key, expires_at=datetime.now(UTC), required_headers={})

    def download_url(self, key: str, *, download_as: str | None = None) -> SignedUrl:
        # The key itself, so a test can see which object was signed.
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
    for name, klass, reg_no, school in STUDENTS:
        sheet.append([name, klass, school, reg_no, "ARUNA DEVI", "TAMIL NADU"])
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


class Pile:
    """A contest's scans, written the way the reader leaves them."""

    def __init__(self, engine: Engine, contest: Evaluation, store: MemoryStore) -> None:
        self.engine = engine
        self.contest = contest
        self.store = store
        self.clock = datetime.now(UTC) - timedelta(hours=1)
        with SyncSession(engine) as db:
            self.students = {
                s.reg_no: s
                for s in db.scalars(select(Student).where(Student.evaluation_id == contest.id))
            }
            for student in self.students.values():
                db.expunge(student)
        self.batch = self.new_batch("achyuta.pdf")
        self.page = 0

    def new_batch(self, filename: str) -> uuid.UUID:
        with SyncSession(self.engine) as db:
            batch = UploadBatch(
                evaluation_id=self.contest.id,
                filename=filename,
                size_bytes=1000,
                status=BatchStatus.DONE.value,
            )
            db.add(batch)
            db.commit()
            return batch.id

    def _tick(self) -> datetime:
        self.clock += timedelta(minutes=1)
        return self.clock

    def _sheet(self, db: SyncSession, **values: Any) -> Sheet:
        self.page += 1
        sheet = Sheet(
            evaluation_id=self.contest.id,
            batch_id=self.batch,
            page_number=self.page,
            image_key=f"img/{self.batch}/{self.page}",
            thumb_key=f"thumb/{self.batch}/{self.page}",
            created_at=self._tick(),
            **values,
        )
        db.add(sheet)
        db.flush()
        self.store.objects[sheet.image_key] = b"\xff\xd8 page " + str(self.page).encode()
        self.store.objects[sheet.thumb_key] = b"\xff\xd8 thumb " + str(self.page).encode()
        return sheet

    def entry(self, reg_no: str, *, follow_on: int = 0, duplicate: bool = False) -> uuid.UUID:
        student = self.students[reg_no]
        with SyncSession(self.engine) as db:
            entry = Entry(
                evaluation_id=self.contest.id,
                student_id=student.id,
                folder_id=student.folder_id,
                batch_id=self.batch,
                sheet_count=1 + follow_on,
                duplicate=duplicate,
                created_at=self._tick(),
            )
            db.add(entry)
            db.flush()
            self._sheet(
                db,
                reading=Reading.MATCHED.value,
                reg_no=reg_no,
                student_id=student.id,
                entry_id=entry.id,
                joined_by="code",
            )
            for _ in range(follow_on):
                self._sheet(
                    db,
                    reading=Reading.NO_CODE.value,
                    entry_id=entry.id,
                    joined_by="position",
                )
            db.commit()
            return entry.id

    def loose(self, reading: Reading = Reading.NO_CODE, reg_no: str | None = None) -> uuid.UUID:
        with SyncSession(self.engine) as db:
            sheet = self._sheet(db, reading=reading.value, reg_no=reg_no)
            db.commit()
            return sheet.id

    def entries_of(self, reg_no: str) -> list[Entry]:
        with SyncSession(self.engine) as db:
            rows = list(
                db.scalars(
                    select(Entry)
                    .where(Entry.student_id == self.students[reg_no].id)
                    .order_by(Entry.created_at)
                )
            )
            for row in rows:
                db.expunge(row)
            return rows

    def sheets(self) -> int:
        with SyncSession(self.engine) as db:
            return int(
                db.scalar(
                    select(func.count())
                    .select_from(Sheet)
                    .where(Sheet.evaluation_id == self.contest.id)
                )
                or 0
            )


@pytest.fixture
def pile(
    client: AsyncClient,
    signed_in_as: SignIn,
    make_evaluation: MakeEvaluation,
    sync_engine: Engine,
    store: MemoryStore,
) -> Callable[..., Awaitable[Pile]]:
    async def _make(module: Module = Module.HANDWRITING, role: Role = Role.ORGANISER) -> Pile:
        contest = make_evaluation(module=module)
        await signed_in_as(Role.ORGANISER)
        response = await client.post(
            f"/api/evaluations/{contest.id}/master",
            files={"file": ("master.xlsx", _master(), "application/octet-stream")},
        )
        assert response.status_code == 200, response.text
        if role is not Role.ORGANISER:
            await signed_in_as(role)
        return Pile(sync_engine, contest, store)

    return _make


MakePile = Callable[..., Awaitable[Pile]]


def _base(pile: Pile) -> str:
    return f"/api/evaluations/{pile.contest.id}"


async def _tiles(client: AsyncClient, pile: Pile, **params: Any) -> dict[str, Any]:
    response = await client.get(f"{_base(pile)}/entries", params=params)
    assert response.status_code == 200, response.text
    return response.json()


async def _counts(client: AsyncClient, pile: Pile) -> dict[str, int]:
    response = await client.get(f"{_base(pile)}/entries/counts")
    assert response.status_code == 200, response.text
    return response.json()["data"]


# -------------------------------------------------------------------- list


class TestTheList:
    async def test_counts_each_kind(self, client: AsyncClient, pile: MakePile) -> None:
        p = await pile()
        p.entry("ADW1001", follow_on=2)
        p.entry("ADW1002")
        p.entry("ADW1002", duplicate=True)
        p.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW9999")
        p.loose()
        p.loose(Reading.FOREIGN)

        assert await _counts(client, p) == {
            "matched": 1,
            "duplicate": 2,
            "unknown": 1,
            "no_code": 2,
        }
        body = await _tiles(client, p)
        assert body["meta"]["total"] == 6

    async def test_a_submission_is_one_tile_however_many_sheets(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        p.entry("ADW1001", follow_on=2)

        [tile] = (await _tiles(client, p))["data"]
        assert tile["kind"] == "matched"
        assert tile["name"] == "DHANISH A"
        assert tile["sheet_count"] == 3
        assert tile["page_number"] == 1, "the labelled sheet stands for the submission"
        assert tile["filename"] == "achyuta.pdf"

    async def test_duplicates_shows_every_one_of_the_students(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        p.entry("ADW1001")
        p.entry("ADW1002")
        p.entry("ADW1002", duplicate=True)

        rows = (await _tiles(client, p, kind="duplicate"))["data"]
        assert [r["reg_no"] for r in rows] == ["ADW1002", "ADW1002"]

    async def test_a_loose_page_carries_what_its_label_said(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        p.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW9999")

        [tile] = (await _tiles(client, p, kind="unknown"))["data"]
        assert tile["reg_no"] == "ADW9999"
        assert tile["name"] is None
        assert tile["student_id"] is None

    @pytest.mark.parametrize(
        ("q", "expected"),
        [
            ("nila", ["ADW1002"]),
            ("adw1003", ["ADW1003"]),
            ("kendriya", ["ADW1003"]),
            ("ADW99", ["ADW9999"]),
            ("100%", []),
        ],
    )
    async def test_searches_name_reg_no_and_school(
        self, client: AsyncClient, pile: MakePile, q: str, expected: list[str]
    ) -> None:
        p = await pile()
        for reg_no in ("ADW1001", "ADW1002", "ADW1003"):
            p.entry(reg_no)
        p.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW9999")

        rows = (await _tiles(client, p, q=q))["data"]
        assert sorted(r["reg_no"] for r in rows) == expected

    async def test_pages_with_a_total(self, client: AsyncClient, pile: MakePile) -> None:
        p = await pile()
        for reg_no in ("ADW1001", "ADW1002", "ADW1003"):
            p.entry(reg_no)
        p.loose()
        p.loose()

        body = await _tiles(client, p, page=3, page_size=2)
        assert len(body["data"]) == 1
        assert body["meta"]["total"] == 5
        assert body["meta"]["has_more"] is False

    async def test_sorts_by_name_with_loose_pages_last(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        p.loose()
        p.entry("ADW1003")
        p.entry("ADW1001")

        rows = (await _tiles(client, p, sort="name"))["data"]
        assert [r["name"] for r in rows] == ["DHANISH A", "RIYA K", None]

    async def test_newest_first_by_default(self, client: AsyncClient, pile: MakePile) -> None:
        p = await pile()
        p.entry("ADW1001")
        p.entry("ADW1002")

        rows = (await _tiles(client, p))["data"]
        assert [r["reg_no"] for r in rows] == ["ADW1002", "ADW1001"]


# ------------------------------------------------------------------ detail


class TestDetail:
    async def test_a_submission_lists_its_pages_and_how_they_joined(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        entry = p.entry("ADW1001", follow_on=1)

        body = (await client.get(f"{_base(p)}/entries/{entry}")).json()["data"]
        assert body["student"]["name"] == "DHANISH A"
        assert [(pg["page_number"], pg["joined_by"]) for pg in body["pages"]] == [
            (1, "code"),
            (2, "position"),
        ]
        assert body["duplicate"] is False

    async def test_a_duplicate_names_the_students_other_submissions(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        first = p.entry("ADW1002")
        second = p.entry("ADW1002", duplicate=True)

        body = (await client.get(f"{_base(p)}/entries/{first}")).json()["data"]
        assert body["duplicate"] is True
        assert [o["id"] for o in body["others"]] == [str(second)]

    async def test_a_loose_page_names_whose_page_came_before_it(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        p.entry("ADW1001")
        sheet = p.loose()

        body = (await client.get(f"{_base(p)}/sheets/{sheet}")).json()["data"]
        assert body["previous_student"]["name"] == "DHANISH A"
        assert body["entry_id"] is None

    async def test_images_are_signed_urls_never_the_bytes(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        """DEVELOPMENT.md: zero images proxied through the API."""
        p = await pile()
        entry = p.entry("ADW1001", follow_on=1)
        sheet = p.loose()

        [*_, tile] = (await _tiles(client, p, sort="oldest"))["data"]
        assert tile["thumb_url"] == f"thumb/{p.batch}/3"
        pages = (await client.get(f"{_base(p)}/entries/{entry}")).json()["data"]["pages"]
        assert [pg["image_url"] for pg in pages] == [f"img/{p.batch}/1", f"img/{p.batch}/2"]
        loose = (await client.get(f"{_base(p)}/sheets/{sheet}")).json()["data"]
        assert loose["image_url"] == f"img/{p.batch}/3"
        assert (await client.get(f"{_base(p)}/sheets/{sheet}/image")).status_code in (404, 405)

    async def test_another_contests_ids_are_not_found(
        self, client: AsyncClient, pile: MakePile, make_evaluation: MakeEvaluation
    ) -> None:
        p = await pile()
        entry = p.entry("ADW1001")
        sheet = p.loose()
        other = make_evaluation("Drawing 2026", module=Module.DRAWING)

        base = f"/api/evaluations/{other.id}"
        assert (await client.get(f"{base}/entries/{entry}")).status_code == 404
        assert (await client.get(f"{base}/sheets/{sheet}")).status_code == 404


# ------------------------------------------------------------------ writes


class TestPuttingItRight:
    async def test_keep_one_removes_the_students_others(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        p.entry("ADW1002")
        second = p.entry("ADW1002", duplicate=True)

        response = await client.post(f"{_base(p)}/entries/{second}/keep")
        assert response.status_code == 200, response.text
        [left] = p.entries_of("ADW1002")
        assert left.id == second
        assert left.duplicate is False
        assert p.sheets() == 1, "the removed submission's sheet went with it"

    async def test_removing_one_of_two_settles_the_other(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        p.entry("ADW1002")
        second = p.entry("ADW1002", duplicate=True)

        response = await client.delete(f"{_base(p)}/entries/{second}")
        assert response.status_code == 200, response.text
        [left] = p.entries_of("ADW1002")
        assert left.duplicate is False
        assert await _counts(client, p) == {
            "matched": 1,
            "duplicate": 0,
            "unknown": 0,
            "no_code": 0,
        }

    async def test_a_loose_handwriting_page_joins_the_students_submission(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        entry = p.entry("ADW1001")
        sheet = p.loose()

        response = await client.post(
            f"{_base(p)}/sheets/{sheet}/assign",
            json={"student_id": str(p.students["ADW1001"].id)},
        )
        assert response.status_code == 200, response.text
        assert response.json()["data"]["entry_id"] == str(entry)
        [only] = p.entries_of("ADW1001")
        assert only.sheet_count == 2
        detail = (await client.get(f"{_base(p)}/entries/{entry}")).json()["data"]
        assert detail["pages"][-1]["joined_by"] == "person"

    async def test_a_loose_page_for_a_student_with_nothing_starts_a_submission(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        sheet = p.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW9999")

        response = await client.post(
            f"{_base(p)}/sheets/{sheet}/assign",
            json={"student_id": str(p.students["ADW1003"].id)},
        )
        assert response.status_code == 200, response.text
        [entry] = p.entries_of("ADW1003")
        assert entry.duplicate is False
        assert (await _counts(client, p))["unknown"] == 0

    async def test_a_drawing_is_always_its_own_submission(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile(Module.DRAWING)
        p.entry("ADW1001")
        sheet = p.loose()

        await client.post(
            f"{_base(p)}/sheets/{sheet}/assign",
            json={"student_id": str(p.students["ADW1001"].id)},
        )
        entries = p.entries_of("ADW1001")
        assert len(entries) == 2
        assert entries[1].duplicate is True

    async def test_a_page_already_in_a_submission_cannot_be_assigned_or_thrown_away(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        entry = p.entry("ADW1001")
        detail = (await client.get(f"{_base(p)}/entries/{entry}")).json()["data"]
        page = detail["pages"][0]["id"]

        assigned = await client.post(
            f"{_base(p)}/sheets/{page}/assign",
            json={"student_id": str(p.students["ADW1002"].id)},
        )
        assert assigned.status_code == 409
        thrown = await client.delete(f"{_base(p)}/sheets/{page}")
        assert thrown.status_code == 409

    async def test_a_loose_page_can_be_thrown_away(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        sheet = p.loose()

        assert (await client.delete(f"{_base(p)}/sheets/{sheet}")).status_code == 200
        assert p.sheets() == 0

    async def test_cannot_assign_to_another_contests_student(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        sheet = p.loose()

        response = await client.post(
            f"{_base(p)}/sheets/{sheet}/assign", json={"student_id": str(uuid.uuid4())}
        )
        assert response.status_code == 404

    async def test_finds_students_with_how_many_submissions_they_have(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile()
        p.entry("ADW1001")

        body = (await client.get(f"{_base(p)}/students", params={"q": "achyuta"})).json()
        found = {m["student"]["reg_no"]: m["entries"] for m in body["data"]}
        assert found == {"ADW1001": 1, "ADW1002": 0}


class TestWhoMay:
    async def test_a_viewer_may_look_but_not_change(
        self, client: AsyncClient, pile: MakePile
    ) -> None:
        p = await pile(role=Role.VIEWER)
        entry = p.entry("ADW1001")

        assert (await client.get(f"{_base(p)}/entries")).status_code == 200
        assert (await client.get(f"{_base(p)}/entries/{entry}")).status_code == 200
        assert (await client.delete(f"{_base(p)}/entries/{entry}")).status_code == 403

    async def test_a_finalised_contest_cannot_be_changed(
        self, client: AsyncClient, pile: MakePile, sync_engine: Engine
    ) -> None:
        p = await pile()
        entry = p.entry("ADW1001")
        with SyncSession(sync_engine) as db:
            contest = db.get(Evaluation, p.contest.id)
            assert contest is not None
            contest.status = EvaluationStatus.FINALISED.value
            contest.finalised_at = datetime.now(UTC)
            db.commit()

        response = await client.delete(f"{_base(p)}/entries/{entry}")
        assert response.status_code == 409
        assert "Reopen it" in response.json()["detail"]
