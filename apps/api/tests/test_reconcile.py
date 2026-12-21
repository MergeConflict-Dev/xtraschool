"""Reconcile, the students list, and late students' sheets (PT-015, PT-007).

Students come in through the real master import. Batches, entries and
sheets are written straight to the database in the shapes the reader
leaves them in -- the reader has its own tests.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from io import BytesIO
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, Module
from extraschool_api.models.intake import BatchStatus, Entry, Reading, Sheet, UploadBatch
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

ACHYUTA = ("ACHYUTA PUBLIC SCHOOL", "ARUNA DEVI", "9876543210")
KENDRIYA = ("KENDRIYA VIDYALAYA", "MANOJ K", "9123456780")
STUDENTS = [
    ("DHANISH A", "I - A1", "ADW1001", *ACHYUTA),
    ("NILA S", "I - A1", "ADW1002", *ACHYUTA),
    ("RIYA K", "II - A1", "ADW1003", *KENDRIYA),
]


def _master(rows: list[tuple[str, ...]]) -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.append(
        ["NAME", "CLASS", "SCHOOL", "REG NO", "COORDINATOR", "COORDINATOR MOBILE", "STATE"]
    )
    for name, klass, reg_no, school, coordinator, mobile in rows:
        sheet.append([name, klass, school, reg_no, coordinator, mobile, "TAMIL NADU"])
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


async def _import(
    client: AsyncClient, contest: Evaluation, rows: list[tuple[str, ...]], *, dry_run: bool = False
) -> dict[str, Any]:
    response = await client.post(
        f"/api/evaluations/{contest.id}/master",
        params={"dry_run": str(dry_run).lower()},
        files={"file": ("master.xlsx", _master(rows), "application/octet-stream")},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


class Scans:
    """What the reader would have left: one batch, pages in order."""

    def __init__(self, engine: Engine, contest: Evaluation) -> None:
        self.engine = engine
        self.contest = contest
        self.page = 0
        self.clock = datetime.now(UTC) - timedelta(hours=1)
        with SyncSession(engine) as db:
            batch = UploadBatch(
                evaluation_id=contest.id,
                filename="bundle.pdf",
                size_bytes=1,
                status=BatchStatus.DONE.value,
            )
            db.add(batch)
            db.commit()
            self.batch = batch.id

    def _student(self, db: SyncSession, reg_no: str) -> Student:
        student = db.scalar(
            select(Student).where(
                Student.evaluation_id == self.contest.id, Student.reg_no == reg_no
            )
        )
        assert student is not None
        return student

    def _sheet(self, db: SyncSession, **values: Any) -> Sheet:
        self.page += 1
        self.clock += timedelta(minutes=1)
        sheet = Sheet(
            evaluation_id=self.contest.id,
            batch_id=self.batch,
            page_number=self.page,
            image_key=f"img/{self.page}",
            thumb_key=f"thumb/{self.page}",
            created_at=self.clock,
            **values,
        )
        db.add(sheet)
        db.flush()
        return sheet

    def entry(self, reg_no: str) -> None:
        with SyncSession(self.engine) as db:
            student = self._student(db, reg_no)
            entry = Entry(
                evaluation_id=self.contest.id,
                student_id=student.id,
                folder_id=student.folder_id,
                batch_id=self.batch,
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
            db.commit()

    def loose(self, reading: Reading = Reading.NO_CODE, reg_no: str | None = None) -> uuid.UUID:
        with SyncSession(self.engine) as db:
            sheet = self._sheet(db, reading=reading.value, reg_no=reg_no)
            db.commit()
            return sheet.id

    def sheets(self) -> list[Sheet]:
        with SyncSession(self.engine) as db:
            rows = list(
                db.scalars(
                    select(Sheet).where(Sheet.batch_id == self.batch).order_by(Sheet.page_number)
                )
            )
            for row in rows:
                db.expunge(row)
            return rows

    def entries_of(self, reg_no: str) -> list[Entry]:
        with SyncSession(self.engine) as db:
            student = self._student(db, reg_no)
            rows = list(db.scalars(select(Entry).where(Entry.student_id == student.id)))
            for row in rows:
                db.expunge(row)
            return rows


@pytest.fixture
def contest(
    make_evaluation: MakeEvaluation,
) -> Callable[..., Evaluation]:
    def _make(module: Module = Module.HANDWRITING) -> Evaluation:
        return make_evaluation(module=module)

    return _make


async def _setup(
    client: AsyncClient,
    signed_in_as: SignIn,
    contest: Evaluation,
    engine: Engine,
    rows: list[tuple[str, ...]] = STUDENTS,
) -> Scans:
    await signed_in_as(Role.ORGANISER)
    await _import(client, contest, rows)
    return Scans(engine, contest)


# ------------------------------------------------------------------ summary


class TestTheSummary:
    async def test_counts_received_missing_and_what_needs_a_person(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine)
        scans.entry("ADW1001")
        scans.entry("ADW1002")
        scans.entry("ADW1002")
        scans.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW9999")
        scans.loose()
        scans.loose(Reading.FOREIGN)

        body = (await client.get(f"/api/evaluations/{c.id}/reconcile")).json()["data"]
        assert (body["students"], body["received"], body["missing"]) == (3, 2, 1)
        assert (body["duplicates"], body["unknown"], body["no_code"]) == (1, 1, 2)
        assert [
            (r["school"], r["students"], r["received"], r["missing"]) for r in body["by_school"]
        ] == [("ACHYUTA PUBLIC SCHOOL", 2, 2, 0), ("KENDRIYA VIDYALAYA", 1, 0, 1)]
        assert [
            (r["coordinator"], r["coordinator_mobile"], r["schools"], r["missing"])
            for r in body["by_coordinator"]
        ] == [("ARUNA DEVI", "9876543210", 1, 0), ("MANOJ K", "9123456780", 1, 1)]

    async def test_a_viewer_does_not_see_coordinators_phone_numbers(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        await _setup(client, signed_in_as, c, sync_engine)
        await signed_in_as(Role.VIEWER)

        body = (await client.get(f"/api/evaluations/{c.id}/reconcile")).json()["data"]
        assert {r["coordinator_mobile"] for r in body["by_coordinator"]} == {None}
        rows = (await client.get(f"/api/evaluations/{c.id}/students")).json()["data"]
        assert {r["coordinator_mobile"] for r in rows} == {None}

    async def test_an_empty_contest_is_all_zeros_not_an_error(
        self, client: AsyncClient, signed_in_as: SignIn, contest: Callable[..., Evaluation]
    ) -> None:
        c = contest()
        await signed_in_as(Role.VIEWER)
        body = (await client.get(f"/api/evaluations/{c.id}/reconcile")).json()["data"]
        assert body["students"] == 0
        assert body["by_school"] == []


# ----------------------------------------------------------------- students


class TestTheStudentsList:
    @pytest.mark.parametrize(
        ("params", "expected"),
        [
            ({"status": "missing"}, ["ADW1003"]),
            ({"status": "received"}, ["ADW1001", "ADW1002"]),
            ({"status": "duplicate"}, ["ADW1002"]),
            ({"school": "KENDRIYA VIDYALAYA"}, ["ADW1003"]),
            ({"coordinator": "ARUNA DEVI", "status": "missing"}, []),
            ({"q": "nila"}, ["ADW1002"]),
            ({"q": "adw100"}, ["ADW1001", "ADW1002", "ADW1003"]),
            ({"class": "1"}, ["ADW1001", "ADW1002"]),
            ({"class": "2", "status": "missing"}, ["ADW1003"]),
            ({"class": "-2"}, []),
        ],
    )
    async def test_filters(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
        params: dict[str, str],
        expected: list[str],
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine)
        scans.entry("ADW1001")
        scans.entry("ADW1002")
        scans.entry("ADW1002")

        rows = (await client.get(f"/api/evaluations/{c.id}/students", params=params)).json()
        assert sorted(r["reg_no"] for r in rows["data"]) == expected

    async def test_sorts_by_any_column_either_way(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine)
        scans.entry("ADW1002")

        async def order(**params: str) -> list[str]:
            response = await client.get(f"/api/evaluations/{c.id}/students", params=params)
            assert response.status_code == 200, response.text
            return [r["reg_no"] for r in response.json()["data"]]

        assert await order(sort="name", dir="desc") == ["ADW1003", "ADW1002", "ADW1001"]
        assert (await order(sort="school", dir="desc"))[0] == "ADW1003"
        assert (await order(sort="class", dir="desc"))[0] == "ADW1003"
        # The missing first -- the ones to chase -- then the other way round.
        assert (await order(sort="sheet"))[-1] == "ADW1002"
        assert (await order(sort="sheet", dir="desc"))[0] == "ADW1002"

    async def test_counts_each_class(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine)
        scans.entry("ADW1001")
        body = (await client.get(f"/api/evaluations/{c.id}/reconcile")).json()["data"]
        assert body["by_class"] == [
            {"key": 1, "name": "Class I", "students": 2, "received": 1},
            {"key": 2, "name": "Class II", "students": 1, "received": 0},
        ]

    async def test_says_how_many_submissions_each_has(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine)
        scans.entry("ADW1002")
        scans.entry("ADW1002")

        rows = (await client.get(f"/api/evaluations/{c.id}/students")).json()["data"]
        assert {r["reg_no"]: r["entries"] for r in rows} == {
            "ADW1001": 0,
            "ADW1002": 2,
            "ADW1003": 0,
        }

    async def test_pages_with_a_total(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        await _setup(client, signed_in_as, c, sync_engine)

        body = (
            await client.get(
                f"/api/evaluations/{c.id}/students", params={"page": 2, "page_size": 2}
            )
        ).json()
        assert [r["reg_no"] for r in body["data"]] == ["ADW1003"]
        assert body["meta"]["total"] == 3

    async def test_downloads_the_missing_as_csv_for_excel(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine)
        scans.entry("ADW1001")

        response = await client.get(
            f"/api/evaluations/{c.id}/students.csv", params={"status": "missing"}
        )
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/csv")
        assert "attachment" in response.headers["content-disposition"]
        assert response.content.startswith("﻿".encode())
        lines = response.content.decode("utf-8-sig").splitlines()
        assert lines[0].startswith("REG NO,NAME,CLASS,SCHOOL,STATE,COORDINATOR,COORDINATOR MOBILE")
        assert [line.split(",")[0] for line in lines[1:]] == ["ADW1002", "ADW1003"]

    async def test_the_csv_leaves_out_phone_numbers_for_a_viewer(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        await _setup(client, signed_in_as, c, sync_engine)
        await signed_in_as(Role.VIEWER)

        text = (await client.get(f"/api/evaluations/{c.id}/students.csv")).content.decode(
            "utf-8-sig"
        )
        assert "MOBILE" not in text
        assert "9876543210" not in text

    async def test_the_csv_does_not_hand_excel_a_formula(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        await _setup(client, signed_in_as, c, sync_engine)
        with SyncSession(sync_engine) as db:
            student = db.scalar(select(Student).where(Student.reg_no == "ADW1001"))
            assert student is not None
            student.name = '=HYPERLINK("http://x")'
            db.commit()

        text = (await client.get(f"/api/evaluations/{c.id}/students.csv")).content.decode(
            "utf-8-sig"
        )
        assert "'=HYPERLINK" in text


# ------------------------------------------------------------------ rematch


class TestLateStudents:
    """Sheets uploaded before their student was in the master."""

    async def test_re_uploading_the_master_matches_them(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine, STUDENTS[:2])
        scans.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW1003")
        scans.loose()
        scans.loose()
        scans.entry("ADW1001")
        scans.loose()

        report = await _import(client, c, STUDENTS)
        assert report["added"] == 1
        assert report["rematched"] == 1

        [entry] = scans.entries_of("ADW1003")
        assert entry.sheet_count == 3, "the two unlabelled pages after it come too"
        pages = scans.sheets()
        assert [(p.reading, p.joined_by) for p in pages[:3]] == [
            ("matched", "code"),
            ("no_code", "position"),
            ("no_code", "position"),
        ]
        assert pages[4].entry_id is None, "a loose page after someone else's is not taken"

    async def test_a_dry_run_says_how_many_would_match_and_changes_nothing(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine, STUDENTS[:2])
        scans.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW1003")

        report = await _import(client, c, STUDENTS, dry_run=True)
        assert report["rematched"] == 1
        assert scans.sheets()[0].entry_id is None

    async def test_a_drawing_takes_no_following_pages(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest(Module.DRAWING)
        scans = await _setup(client, signed_in_as, c, sync_engine, STUDENTS[:2])
        scans.loose(Reading.UNKNOWN_STUDENT, reg_no="adw1003")
        scans.loose()

        report = await _import(client, c, STUDENTS)
        assert report["rematched"] == 1, "REG NO matching ignores case"
        [entry] = scans.entries_of("ADW1003")
        assert entry.sheet_count == 1
        assert scans.sheets()[1].entry_id is None

    async def test_a_student_who_already_had_a_submission_gets_a_duplicate(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine)
        scans.entry("ADW1003")
        # Read while the master did not have the student, as it was then.
        scans.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW1003")

        report = await _import(client, c, STUDENTS)
        assert report["rematched"] == 1
        entries = scans.entries_of("ADW1003")
        assert len(entries) == 2
        assert any(e.duplicate for e in entries)

    async def test_labels_for_nobody_stay_unknown(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        contest: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        c = contest()
        scans = await _setup(client, signed_in_as, c, sync_engine)
        scans.loose(Reading.UNKNOWN_STUDENT, reg_no="ADW9999")

        report = await _import(client, c, STUDENTS)
        assert report["rematched"] == 0
        assert scans.sheets()[0].reading == "unknown_student"
