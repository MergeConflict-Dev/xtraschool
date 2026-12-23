"""The student master (PT-006).

The fixture workbook is shaped like the one the client sent: an HW sheet
and a DD sheet, headed NAME, CLASS, SCHOOL, three blank columns, REG NO, a
blank, COORDINATOR MOBILE, COORDINATOR, STATE -- with the mobile stored as a
number, the way Excel keeps it.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable, Sequence
from io import BytesIO
from typing import Any

from httpx import AsyncClient, Response
from openpyxl import Workbook
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.audit import AuditLine
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import BatchStatus, Entry, Reading, Sheet, UploadBatch
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services.student_sheets import read_class, read_mobile

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

HEADER = (
    "NAME",
    "CLASS",
    "SCHOOL",
    None,
    None,
    None,
    "REG NO",
    None,
    "COORDINATOR MOBILE",
    "COORDINATOR",
    "STATE",
)
SCHOOL = "ACHYUTA PUBLIC SCHOOL, DINDIGUL"


def _row(
    name: str,
    klass: str,
    reg_no: str,
    *,
    school: str = SCHOOL,
    state: str = "TAMIL NADU",
    mobile: Any = 7538816556,
    coordinator: str = "ARUNA DEVI",
) -> tuple[Any, ...]:
    return (name, klass, school, None, None, None, reg_no, None, mobile, coordinator, state)


HW_ROWS = [
    _row("DHANISH A", "I - A1", "ADW1001"),
    _row("DHANVIKAA. M", "I - A1", "ADW1002"),
    _row("AAYANSH GUPTA", "I - A2", "ADW1005"),
    _row("KIRITHIK  SHANKAR. M", "II - A1", "ADW1023"),
]
DD_ROWS = [
    _row("ALDRIN DANIEL A.J", "LKG A1", "ADD1001", mobile=7538816556.0, coordinator="ARUNADEVI"),
    _row("DILBERT CHRISTO", "LKG A2", "ADD1008", mobile=7538816556.0),
    _row("LITHIK R", "UKG A1", "ADD1024", mobile=7538816556.0),
    _row("HARSHA R", "IX - B", "ADD1100", mobile=7538816556.0),
    _row("KAVI P", "V - B", "ADD1101", mobile=7538816556.0),
]


def _workbook(
    sheets: dict[str, Sequence[Sequence[Any]]], *, header: Sequence[Any] = HEADER
) -> bytes:
    book = Workbook()
    book.remove(book.active)
    for title, rows in sheets.items():
        sheet = book.create_sheet(title)
        sheet.append(list(header))
        for row in rows:
            sheet.append(list(row))
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


MASTER = _workbook({"HW": HW_ROWS, "DD": DD_ROWS})


async def _upload(
    client: AsyncClient,
    evaluation_id: uuid.UUID,
    data: bytes = MASTER,
    *,
    filename: str = "master.xlsx",
    **params: Any,
) -> Response:
    return await client.post(
        f"/api/evaluations/{evaluation_id}/master",
        params={
            key: str(value).lower() if isinstance(value, bool) else value
            for key, value in params.items()
        },
        files={"file": (filename, data, "application/octet-stream")},
    )


async def _tree(client: AsyncClient, evaluation_id: uuid.UUID) -> list[dict]:
    response = await client.get(f"/api/evaluations/{evaluation_id}/folders")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _students(engine: Engine, evaluation_id: uuid.UUID) -> dict[str, Student]:
    with SyncSession(engine) as db:
        rows = db.execute(select(Student).where(Student.evaluation_id == evaluation_id)).scalars()
        return {student.reg_no: student for student in rows}


class TestReadingTheSheet:
    def test_classes_are_read_into_grade_and_section(self) -> None:
        assert read_class("I - A1") is not None
        parts = read_class("I - A1")
        assert parts is not None and (parts.grade, parts.section) == ("I", "A1")
        parts = read_class("LKG A1")
        assert parts is not None and (parts.grade, parts.section, parts.folder_name) == (
            "LKG",
            "A1",
            "LKG",
        )
        parts = read_class("VIII - A3")
        assert parts is not None and (parts.grade, parts.folder_name) == ("VIII", "Class VIII")
        parts = read_class("10 B")
        assert parts is not None and (parts.grade, parts.section) == ("10", "B")

    def test_something_that_is_not_a_class_is_not_guessed_at(self) -> None:
        """XIII would otherwise be Class XII, section I."""
        assert read_class("XIII") is None
        assert read_class("Ruby") is None

    def test_mobiles_are_cleaned_to_ten_digits(self) -> None:
        assert read_mobile(7538816556) == ("7538816556", None)
        assert read_mobile(7538816556.0) == ("7538816556", None)
        assert read_mobile("+91 75388 16556") == ("7538816556", None)
        assert read_mobile("07538816556") == ("7538816556", None)
        assert read_mobile(None) == (None, None)
        number, problem = read_mobile("7.539E+09")
        assert number is None and problem is not None and "loses digits" in problem
        number, problem = read_mobile("12345")
        assert number is None and problem is not None


class TestTheGate:
    async def test_a_viewer_cannot_upload(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.VIEWER)
        assert (await _upload(client, contest.id)).status_code == 403

    async def test_an_evaluator_can(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.EVALUATOR, evaluation_id=contest.id)
        assert (await _upload(client, contest.id)).status_code == 200

    async def test_a_grant_on_one_contest_does_not_reach_another(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        mine = make_evaluation("Mine")
        theirs = make_evaluation("Theirs")
        await signed_in_as(Role.ORGANISER, evaluation_id=mine.id)
        assert (await _upload(client, theirs.id)).status_code == 403

    async def test_a_finalised_contest_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation(status=EvaluationStatus.FINALISED)
        await signed_in_as(Role.ORGANISER)
        response = await _upload(client, contest.id)
        assert response.status_code == 409
        assert "Reopen" in response.json()["detail"]


class TestImporting:
    async def test_a_preview_writes_nothing(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)

        response = await _upload(client, contest.id, dry_run=True)
        assert response.status_code == 200, response.text
        report = response.json()["data"]
        assert report["dry_run"] is True
        assert report["added"] == len(HW_ROWS)
        # Tamil Nadu, the school, Class I with A1 and A2, Class II with A1.
        assert report["folders_added"] == 7
        assert _students(sync_engine, contest.id) == {}
        assert await _tree(client, contest.id) == []

    async def test_a_preview_shows_the_first_students_as_stored(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)

        report = (await _upload(client, contest.id, dry_run=True)).json()["data"]
        assert [row["reg_no"] for row in report["sample"]] == [
            "ADW1001",
            "ADW1002",
            "ADW1005",
            "ADW1023",
        ]
        first = report["sample"][0]
        assert first == {
            "row": 2,
            "reg_no": "ADW1001",
            "name": "DHANISH A",
            "class_label": "I - A1",
            "school": SCHOOL,
            "state": "TAMIL NADU",
            "coordinator": "ARUNA DEVI",
            "action": "added",
        }
        # The coordinator's mobile is never in the preview.
        assert "coordinator_mobile" not in first

    async def test_it_builds_state_school_class_section(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)

        report = (await _upload(client, contest.id)).json()["data"]
        assert (report["added"], report["rejected"]) == (4, 0)

        tree = await _tree(client, contest.id)
        assert [(n["name"], n["kind"], n["students"]) for n in tree] == [("TAMIL NADU", "state", 4)]
        school = tree[0]["children"][0]
        assert (school["name"], school["kind"], school["students"]) == (SCHOOL, "school", 4)
        classes = [(c["name"], c["kind"], c["students"]) for c in school["children"]]
        assert classes == [("Class I", "class", 3), ("Class II", "class", 1)]
        sections = [(s["name"], s["students"]) for s in school["children"][0]["children"]]
        assert sections == [("A1", 2), ("A2", 1)]

        student = _students(sync_engine, contest.id)["ADW1023"]
        assert student.name == "KIRITHIK SHANKAR. M"  # double space collapsed
        assert (student.class_label, student.grade, student.section) == ("II - A1", "II", "A1")
        assert (student.coordinator, student.coordinator_mobile) == ("ARUNA DEVI", "7538816556")

    async def test_a_drawing_contest_reads_the_drawing_sheet(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation("Drawing 2026", module=Module.DRAWING)
        await signed_in_as(Role.ORGANISER)

        report = (await _upload(client, contest.id)).json()["data"]
        assert (report["sheet"], report["sheets"]) == ("DD", ["HW", "DD"])
        assert report["added"] == len(DD_ROWS)
        assert _students(sync_engine, contest.id)["ADD1001"].coordinator_mobile == "7538816556"

    async def test_classes_sort_by_grade_not_by_name(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """By name, IX sorts before V and UKG after LKG only by luck."""
        contest = make_evaluation("Drawing 2026", module=Module.DRAWING)
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)

        school = (await _tree(client, contest.id))[0]["children"][0]
        assert [c["name"] for c in school["children"]] == ["LKG", "UKG", "Class V", "Class IX"]

    async def test_another_sheet_can_be_chosen(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)

        report = (await _upload(client, contest.id, sheet="dd", dry_run=True)).json()["data"]
        assert (report["sheet"], report["added"]) == ("DD", len(DD_ROWS))

        response = await _upload(client, contest.id, sheet="Results", dry_run=True)
        assert response.status_code == 422
        assert "HW, DD" in response.json()["detail"]

    async def test_one_state_spelt_two_ways_is_one_folder(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        data = _workbook(
            {
                "HW": [
                    _row("A", "I - A1", "R1", state="TAMIL NADU"),
                    _row("B", "I - A1", "R2", state="Tamil  Nadu"),
                ]
            }
        )
        await _upload(client, contest.id, data)

        tree = await _tree(client, contest.id)
        assert [(n["name"], n["students"]) for n in tree] == [("TAMIL NADU", 2)]
        assert _students(sync_engine, contest.id)["R2"].state == "TAMIL NADU"

    async def test_a_header_below_a_title_row_is_found(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        book = Workbook()
        sheet = book.active
        sheet.append(["Handwriting contest 2026 — Achyuta"])
        sheet.append([])
        sheet.append(["Student Name", "Std", "School Name", "Reg. No.", "State"])
        sheet.append(["DHANISH A", "I - A1", SCHOOL, "ADW1001", "TAMIL NADU"])
        buffer = BytesIO()
        book.save(buffer)

        report = (await _upload(client, contest.id, buffer.getvalue())).json()["data"]
        assert (report["added"], report["rejected"]) == (1, 0)

    async def test_a_csv_is_read_too(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        data = (
            f'NAME,CLASS,SCHOOL,REG NO,STATE\r\nDHANISH A,I - A1,"{SCHOOL}",ADW1001,TAMIL NADU\r\n'
        ).encode()
        report = (await _upload(client, contest.id, data, filename="master.csv")).json()["data"]
        assert (report["sheet"], report["added"]) == ("CSV", 1)


class TestWhatIsWrongWithARow:
    async def test_bad_rows_are_named_and_the_rest_apply(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        data = _workbook(
            {
                "HW": [
                    _row("DHANISH A", "I - A1", "ADW1001"),
                    _row("NO NUMBER", "I - A1", ""),
                    _row("SAME NUMBER", "I - A1", "ADW1001"),
                    _row("ODD CLASS", "Sunflower", "ADW1003"),
                    _row("BAD PHONE", "I - A1", "ADW1004", mobile="12345"),
                ]
            }
        )
        report = (await _upload(client, contest.id, data)).json()["data"]

        assert (report["added"], report["rejected"], report["warnings"]) == (2, 3, 1)
        problems = {row["row"]: row for row in report["rows"]}
        assert problems[3]["reason"] == "No REG NO in this row."
        assert problems[4]["reason"] == "REG NO ADW1001 is already used at row 2."
        assert "Sunflower" in problems[5]["reason"]
        assert problems[6]["action"] == "added" and "ten-digit" in problems[6]["warning"]

        stored = _students(sync_engine, contest.id)
        assert set(stored) == {"ADW1001", "ADW1004"}
        assert stored["ADW1001"].name == "DHANISH A"  # the first keeps the number
        assert stored["ADW1004"].coordinator_mobile is None

    async def test_a_missing_column_fails_the_file(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        data = _workbook({"HW": [("A", "I - A1", "R1")]}, header=("NAME", "CLASS", "REG NO"))
        response = await _upload(client, contest.id, data)
        assert response.status_code == 422
        assert response.json()["detail"] == "Sheet HW has no SCHOOL, STATE column."

    async def test_a_file_that_is_not_a_spreadsheet(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        response = await _upload(client, contest.id, b"PK\x03\x04 not really a zip")
        assert response.status_code == 422


class TestUploadingAgain:
    async def test_the_same_file_twice_changes_nothing(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)

        report = (await _upload(client, contest.id)).json()["data"]
        assert (report["added"], report["updated"], report["unchanged"]) == (0, 0, 4)
        assert report["folders_added"] == 0

    async def test_a_correction_updates_and_moves_the_student(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)

        corrected = _workbook({"HW": [_row("DHANISH ARUN", "II - A1", "adw1001")]})
        report = (await _upload(client, contest.id, corrected)).json()["data"]
        assert (report["updated"], report["not_in_file"]) == (1, 3)

        stored = _students(sync_engine, contest.id)
        assert len(stored) == 4  # nobody removed for being left out
        assert (stored["ADW1001"].name, stored["ADW1001"].grade) == ("DHANISH ARUN", "II")


class TestTheFoldersAfterwards:
    async def test_a_folder_with_students_cannot_be_deleted(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)

        section = (await _tree(client, contest.id))[0]["children"][0]["children"][0]["children"][0]
        response = await client.delete(f"/api/evaluations/{contest.id}/folders/{section['id']}")
        assert response.status_code == 409
        assert "2 student(s)" in response.json()["detail"]

    async def test_renaming_a_school_renames_it_on_its_students(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        """Labels print the school from the student row; a rename that
        stopped at the folder would print the old name."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)

        school = (await _tree(client, contest.id))[0]["children"][0]
        response = await client.patch(
            f"/api/evaluations/{contest.id}/folders/{school['id']}",
            json={"name": "Achyuta Public School"},
        )
        assert response.status_code == 200, response.text
        schools = {s.school for s in _students(sync_engine, contest.id).values()}
        assert schools == {"Achyuta Public School"}


# ------------------------------------------------------------------ removing


def _give_sheet(engine: Engine, evaluation_id: uuid.UUID, student: Student) -> None:
    """A submission with one page, in the shape intake leaves it."""
    with SyncSession(engine) as db:
        batch = UploadBatch(
            evaluation_id=evaluation_id,
            filename="bundle.pdf",
            size_bytes=1,
            status=BatchStatus.DONE.value,
        )
        db.add(batch)
        db.flush()
        entry = Entry(
            evaluation_id=evaluation_id,
            student_id=student.id,
            folder_id=student.folder_id,
            batch_id=batch.id,
        )
        db.add(entry)
        db.flush()
        db.add(
            Sheet(
                evaluation_id=evaluation_id,
                batch_id=batch.id,
                page_number=1,
                image_key="img",
                thumb_key="img.thumb",
                reading=Reading.MATCHED.value,
                reg_no=student.reg_no,
                student_id=student.id,
                entry_id=entry.id,
                joined_by="code",
            )
        )
        db.commit()


async def _remove(
    client: AsyncClient, evaluation_id: uuid.UUID, *students: Student | uuid.UUID
) -> Response:
    ids = [str(s.id if isinstance(s, Student) else s) for s in students]
    return await client.post(f"/api/evaluations/{evaluation_id}/students/remove", json={"ids": ids})


class TestRemovingStudents:
    async def test_it_removes_several_and_every_count_follows(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)
        students = _students(sync_engine, contest.id)
        assert len(students) == 4
        before = (await client.get(f"/api/evaluations/{contest.id}/overview")).json()["data"]
        assert before["students"] == 4

        # A repeat is counted once.
        response = await _remove(
            client, contest.id, students["ADW1001"], students["ADW1002"], students["ADW1001"]
        )
        assert response.status_code == 200, response.text
        assert response.json()["data"] == {"removed": 2}

        assert set(_students(sync_engine, contest.id)) == {"ADW1005", "ADW1023"}
        listed = (await client.get(f"/api/evaluations/{contest.id}/students")).json()
        assert listed["meta"]["total"] == 2
        summary = (await client.get(f"/api/evaluations/{contest.id}/reconcile")).json()["data"]
        assert (summary["students"], summary["missing"]) == (2, 2)
        after = (await client.get(f"/api/evaluations/{contest.id}/overview")).json()["data"]
        assert after["students"] == 2

        with SyncSession(sync_engine) as db:
            line = db.scalars(
                select(AuditLine).where(
                    AuditLine.evaluation_id == contest.id, AuditLine.action == "students.removed"
                )
            ).one()
        assert line.target == "2 students"
        assert line.detail == {"removed": 2, "reg_nos": ["ADW1001", "ADW1002"]}

    async def test_one_with_sheets_stops_the_whole_request(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        """Their work would be orphaned. Nobody goes, and the answer says why."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)
        students = _students(sync_engine, contest.id)
        _give_sheet(sync_engine, contest.id, students["ADW1001"])

        response = await _remove(client, contest.id, students["ADW1001"], students["ADW1002"])
        assert response.status_code == 409
        assert response.json()["detail"].startswith("1 of these students has sheets already")
        assert len(_students(sync_engine, contest.id)) == 4

        # Without them, it goes through.
        response = await _remove(client, contest.id, students["ADW1002"])
        assert response.json()["data"] == {"removed": 1}

    async def test_a_viewer_and_an_evaluator_cannot(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        """An Evaluator may upload the master; taking a child out of it is
        the organiser's decision."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)
        student = _students(sync_engine, contest.id)["ADW1001"]

        await signed_in_as(Role.VIEWER)
        assert (await _remove(client, contest.id, student)).status_code == 403
        await signed_in_as(Role.EVALUATOR, evaluation_id=contest.id)
        assert (await _remove(client, contest.id, student)).status_code == 403
        assert len(_students(sync_engine, contest.id)) == 4

    async def test_another_contests_student_is_a_404_and_nothing_goes(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        mine = make_evaluation("Mine")
        theirs = make_evaluation("Theirs")
        await signed_in_as(Role.ORGANISER)
        await _upload(client, mine.id)
        await _upload(client, theirs.id)
        own = _students(sync_engine, mine.id)["ADW1001"]
        other = _students(sync_engine, theirs.id)["ADW1002"]

        response = await _remove(client, mine.id, own, other)
        assert response.status_code == 404
        assert "1 of these students is not in this contest" in response.json()["detail"]
        assert (await _remove(client, mine.id, uuid.uuid4())).status_code == 404
        assert len(_students(sync_engine, mine.id)) == 4
        assert len(_students(sync_engine, theirs.id)) == 4

    async def test_a_finalised_contest_is_refused(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _upload(client, contest.id)
        student = _students(sync_engine, contest.id)["ADW1001"]
        assert (await client.post(f"/api/evaluations/{contest.id}/finalise")).status_code == 200

        response = await _remove(client, contest.id, student)
        assert response.status_code == 409
        assert "Reopen" in response.json()["detail"]

    async def test_the_list_is_bounded(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        assert (await _remove(client, contest.id)).status_code == 422
        too_many = [uuid.uuid4() for _ in range(501)]
        assert (await _remove(client, contest.id, *too_many)).status_code == 422
