"""QR labels (PT-010).

The test that matters prints a real PDF, renders it at a printer's 300 dpi
and reads the QR codes back off the pixels. A label that looks right and
does not scan is the failure that would only show up at intake, after a
thousand of them had been stuck on paper.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from io import BytesIO
from typing import Any

import pypdfium2 as pdfium
import pytest
import zxingcpp
from httpx import AsyncClient, Response
from openpyxl import Workbook
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.print_run import PrintRun
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import labels
from extraschool_api.services.labels import parse_payload, qr_payload

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

# The master as the client sends it, trimmed to what labels need. Copied
# from test_students rather than imported: pytest runs in importlib mode,
# where one test module cannot import another.
HEADER = ("NAME", "CLASS", "SCHOOL", "REG NO", "COORDINATOR", "STATE")


def _row(
    name: str, klass: str, reg_no: str, *, school: str, state: str, coordinator: str = "ARUNA DEVI"
) -> tuple[str, ...]:
    return (name, klass, school, reg_no, coordinator, state)


def _workbook(sheets: dict[str, list[tuple[str, ...]]]) -> bytes:
    book = Workbook()
    book.remove(book.active)
    for title, rows in sheets.items():
        sheet = book.create_sheet(title)
        sheet.append(list(HEADER))
        for row in rows:
            sheet.append(list(row))
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


async def _upload(client: AsyncClient, evaluation_id: uuid.UUID, data: bytes) -> Response:
    return await client.post(
        f"/api/evaluations/{evaluation_id}/master",
        files={"file": ("master.xlsx", data, "application/octet-stream")},
    )


KA = "KARNATAKA"
TN = "TAMIL NADU"
ACHYUTA = "ACHYUTA PUBLIC SCHOOL, DINDIGUL"
KV = "KENDRIYA VIDYALAYA, HEBBAL"

MASTER = _workbook(
    {
        "HW": [
            # Deliberately out of order: the PDF sorts them.
            _row("RIYA K", "II - A1", "ADW1004", school=ACHYUTA, state=TN),
            _row("DHANISH A", "I - A1", "ADW1001", school=ACHYUTA, state=TN),
            _row("NILA S", "LKG A1", "ADW1003", school=ACHYUTA, state=TN, coordinator="MEENA"),
            _row("AARAV P", "X - B", "ADW2001", school=KV, state=KA, coordinator="RAVI"),
            _row("DIYA M", "IX - B", "ADW2002", school=KV, state=KA, coordinator="RAVI"),
        ]
    }
)


async def _contest_with_students(
    client: AsyncClient,
    signed_in_as: SignIn,
    make_evaluation: MakeEvaluation,
    role: Role = Role.ORGANISER,
) -> Evaluation:
    contest = make_evaluation()
    await signed_in_as(Role.ORGANISER)
    assert (await _upload(client, contest.id, MASTER)).status_code == 200
    if role is not Role.ORGANISER:
        await client.post("/api/auth/logout")
        await signed_in_as(role)
    return contest


def _read_codes(pdf: bytes) -> list[list[str]]:
    """Every QR on every page, in reading order, as decoded text."""
    pages: list[list[str]] = []
    document = pdfium.PdfDocument(pdf)
    for page in document:
        image = page.render(scale=300 / 72).to_pil()
        found = zxingcpp.read_barcodes(image)
        # Reading order: rows top to bottom, then left to right.
        found.sort(
            key=lambda code: (round(code.position.top_left.y / 100), code.position.top_left.x)
        )
        pages.append([code.text for code in found])
    return pages


def _pdf(client: AsyncClient, contest_id: uuid.UUID, **params: Any) -> Awaitable[Any]:
    return client.get(f"/api/evaluations/{contest_id}/labels.pdf", params=params)


class TestTheQr:
    def test_it_carries_everything_but_the_mobile(self) -> None:
        student = Student(
            reg_no="ADW1001",
            name="DHANISH A",
            class_label="I - A1",
            school=ACHYUTA,
            state=TN,
            coordinator="ARUNA DEVI",
            coordinator_mobile="7538816556",
        )
        payload = qr_payload(student)
        assert payload == f"ES1|ADW1001|DHANISH A|I - A1|{ACHYUTA}|{TN}|ARUNA DEVI"
        assert "7538816556" not in payload

    def test_a_pipe_in_a_field_cannot_shift_the_others(self) -> None:
        student = Student(
            reg_no="R1", name="A|B", class_label="I", school="S\nT", state=TN, coordinator=None
        )
        parsed = parse_payload(qr_payload(student))
        assert parsed is not None
        assert (parsed["name"], parsed["school"], parsed["coordinator"]) == ("A B", "S T", "")

    def test_a_code_that_is_not_ours_is_refused(self) -> None:
        assert parse_payload("https://example.com") is None
        assert parse_payload("ES2|R1|a|b|c|d|e") is None
        assert parse_payload("ES1||a|b|c|d|e") is None


class TestTheGate:
    async def test_a_viewer_may_see_the_counts_but_not_print(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation, Role.VIEWER)
        summary = await client.get(f"/api/evaluations/{contest.id}/labels/summary")
        assert summary.status_code == 200
        assert (await _pdf(client, contest.id)).status_code == 403

    async def test_a_grant_on_one_contest_does_not_print_another(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        theirs = await _contest_with_students(client, signed_in_as, make_evaluation)
        mine = make_evaluation("Mine")
        await client.post("/api/auth/logout")
        await signed_in_as(Role.EVALUATOR, evaluation_id=mine.id)
        assert (await _pdf(client, theirs.id)).status_code == 403


class TestChoosing:
    async def test_the_summary_counts_and_offers_the_choices(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)
        data = (await client.get(f"/api/evaluations/{contest.id}/labels/summary")).json()["data"]

        assert (data["students"], data["labels"], data["pages"]) == (5, 5, 1)
        assert [(s["name"], s["students"]) for s in data["states"]] == [(KA, 2), (TN, 3)]
        assert [(s["name"], s["state"]) for s in data["schools"]] == [(KV, KA), (ACHYUTA, TN)]
        assert [c["name"] for c in data["coordinators"]] == ["ARUNA DEVI", "MEENA", "RAVI"]

    async def test_a_choice_narrows_the_ones_below_it_but_not_itself(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """Picking Tamil Nadu must still offer Karnataka, or the only way to
        change one's mind is to clear everything."""
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)
        data = (
            await client.get(
                f"/api/evaluations/{contest.id}/labels/summary", params={"state": "tamil nadu"}
            )
        ).json()["data"]

        assert data["students"] == 3
        assert len(data["states"]) == 2
        assert [s["name"] for s in data["schools"]] == [ACHYUTA]
        assert [c["name"] for c in data["coordinators"]] == ["ARUNA DEVI", "MEENA"]

    async def test_a_class_narrows_the_labels_and_keeps_every_class_offered(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)
        base = f"/api/evaluations/{contest.id}/labels"
        everyone = (await client.get(f"{base}/summary")).json()["data"]
        assert [(c["key"], c["name"], c["students"]) for c in everyone["classes"]] == [
            (-2, "LKG", 1),
            (1, "Class I", 1),
            (2, "Class II", 1),
            (9, "Class IX", 1),
            (10, "Class X", 1),
        ]
        tamil = (await client.get(f"{base}/summary", params={"state": TN})).json()["data"]
        assert [c["key"] for c in tamil["classes"]] == [-2, 1, 2]

        tenth = (await client.get(f"{base}/summary", params={"class": 10})).json()["data"]
        assert tenth["students"] == 1
        assert len(tenth["classes"]) == 5
        listed = (await client.get(f"{base}/students", params={"class": 10})).json()
        assert [row["name"] for row in listed["data"]] == ["AARAV P"]
        assert (await client.get(f"{base}/summary", params={"class": 13})).status_code == 422


class TestPrinting:
    async def test_every_label_scans_back_to_its_student_in_handling_order(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)

        response = await _pdf(client, contest.id)
        assert response.status_code == 200, response.text
        assert response.headers["content-type"] == "application/pdf"
        assert 'filename="handwriting-2026-labels.pdf"' in response.headers["content-disposition"]

        (page,) = _read_codes(response.content)
        reg_nos = [parse_payload(text)["reg_no"] for text in page]  # type: ignore[index]
        # State, then school, then class in grade order (LKG before I
        # before II, IX before X) -- the order the sheets are handled in.
        assert reg_nos == ["ADW2002", "ADW2001", "ADW1003", "ADW1001", "ADW1004"]

    async def test_one_coordinators_bundle(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)

        response = await _pdf(client, contest.id, coordinator="Ravi")
        (page,) = _read_codes(response.content)
        assert {parse_payload(text)["coordinator"] for text in page} == {"RAVI"}  # type: ignore[index]
        assert (
            'filename="handwriting-2026-ravi-labels.pdf"' in response.headers["content-disposition"]
        )

    async def test_copies_repeat_each_student_side_by_side(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)

        response = await _pdf(client, contest.id, state=KA, copies=2)
        (page,) = _read_codes(response.content)
        assert [parse_payload(text)["reg_no"] for text in page] == [  # type: ignore[index]
            "ADW2002",
            "ADW2002",
            "ADW2001",
            "ADW2001",
        ]

    async def test_it_is_logged(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)
        await _pdf(client, contest.id, school=KV, copies=2)

        runs = (await client.get(f"/api/evaluations/{contest.id}/labels/runs")).json()["data"]
        assert len(runs) == 1
        assert (runs[0]["filters"], runs[0]["students"], runs[0]["copies"], runs[0]["pages"]) == (
            {"school": KV},
            2,
            2,
            1,
        )
        assert runs[0]["printed_by"]
        with SyncSession(sync_engine) as db:
            assert db.execute(select(PrintRun)).scalars().one().printed_by is not None

    async def test_nothing_to_print_says_so(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)
        response = await _pdf(client, contest.id, coordinator="NOBODY")
        assert response.status_code == 422
        assert response.json()["detail"] == "No students match that selection."

    async def test_too_many_for_one_file_asks_for_a_narrower_choice(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)
        monkeypatch.setattr(labels, "MAX_LABELS", 4)

        response = await _pdf(client, contest.id)
        assert response.status_code == 422
        assert "Choose a state, school or coordinator" in response.json()["detail"]
        assert (await _pdf(client, contest.id, state=KA)).status_code == 200

    async def test_more_than_a_sheet_runs_onto_more_pages(self) -> None:
        students = [
            Student(
                reg_no=f"R{i:03}",
                name="A",
                class_label="I - A1",
                school="S",
                state="X",
                coordinator=None,
            )
            for i in range(25)
        ]
        data, pages = labels.render(students)
        assert pages == 2
        decoded = _read_codes(data)
        assert [len(page) for page in decoded] == [24, 1]


class TestBrowsingTheCodes:
    async def test_a_page_of_students_in_print_order_with_their_codes(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(
            client, signed_in_as, make_evaluation, role=Role.VIEWER
        )
        response = await client.get(
            f"/api/evaluations/{contest.id}/labels/students", params={"page_size": 3}
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["meta"]["total"] == 5
        assert body["meta"]["has_more"] is True
        # Karnataka before Tamil Nadu, then school, then class order.
        assert [row["reg_no"] for row in body["data"]] == ["ADW2002", "ADW2001", "ADW1003"]
        first = body["data"][0]
        assert first["qr"].startswith("data:image/svg+xml")

    async def test_search_and_filters_narrow_the_list(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)
        url = f"/api/evaluations/{contest.id}/labels/students"
        by_name = (await client.get(url, params={"q": "riya k"})).json()
        assert [row["reg_no"] for row in by_name["data"]] == ["ADW1004"]
        by_reg = (await client.get(url, params={"q": "adw20", "state": KA})).json()
        assert by_reg["meta"]["total"] == 2
        by_coordinator = (await client.get(url, params={"coordinator": "meena"})).json()
        assert [row["name"] for row in by_coordinator["data"]] == ["NILA S"]
        nothing = (await client.get(url, params={"q": "100%"})).json()
        assert nothing["meta"]["total"] == 0

    async def test_one_students_label_can_be_reprinted(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = await _contest_with_students(client, signed_in_as, make_evaluation)
        response = await _pdf(client, contest.id, reg_no="adw1004", copies=2)
        assert response.status_code == 200, response.text
        codes = _read_codes(response.content)
        assert len(codes) == 1
        assert [parse_payload(text)["reg_no"] for text in codes[0]] == ["ADW1004", "ADW1004"]  # type: ignore[index]
        runs = (await client.get(f"/api/evaluations/{contest.id}/labels/runs")).json()["data"]
        assert runs[0]["filters"] == {"reg_no": "adw1004"}
