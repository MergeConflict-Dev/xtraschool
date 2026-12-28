"""One student's sheets, uploaded from their row.

The pages are real: a PDF drawn with the real label, or a photo of one,
read by the same reader the bundles go through. Helpers are copied from
test_intake rather than imported (pytest's importlib mode).
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from io import BytesIO

import pytest
from fastapi import FastAPI
from httpx import AsyncClient, Response
from openpyxl import Workbook
from PIL import Image
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import Entry, Sheet, UploadBatch
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import labels
from extraschool_api.services.storage import SignedUrl, batch_page_key, batch_source_key

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

SCHOOL = "ACHYUTA PUBLIC SCHOOL, DINDIGUL"
STUDENTS = [
    ("DHANISH A", "I - A1", "ADW1001"),
    ("NILA S", "I - A1", "ADW1002"),
]


@dataclass
class MemoryStore:
    objects: dict[str, bytes] = field(default_factory=dict)

    def upload_url(self, key: str, *, content_type: str) -> SignedUrl:
        return SignedUrl(
            url=f"https://storage.test/{key}",
            expires_at=datetime.now(UTC) + timedelta(minutes=5),
            required_headers={"Content-Type": content_type},
        )

    def download_url(self, key: str, *, download_as: str | None = None) -> SignedUrl:
        return SignedUrl(
            url=f"https://storage.test/{key}", expires_at=datetime.now(UTC), required_headers={}
        )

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


async def _contest(
    client: AsyncClient,
    signed_in_as: SignIn,
    make_evaluation: MakeEvaluation,
    *,
    module: Module = Module.HANDWRITING,
) -> Evaluation:
    contest = make_evaluation("Contest 2026", module=module)
    await signed_in_as(Role.ORGANISER)
    response = await client.post(
        f"/api/evaluations/{contest.id}/master",
        files={"file": ("master.xlsx", _master(), "application/octet-stream")},
    )
    assert response.status_code == 200, response.text
    return contest


def _student_id(engine: Engine, contest_id: uuid.UUID, reg_no: str) -> uuid.UUID:
    with SyncSession(engine) as db:
        return db.execute(
            select(Student.id).where(Student.evaluation_id == contest_id, Student.reg_no == reg_no)
        ).scalar_one()


def _label(pdf: Canvas, reg_no: str, *, name: str = "SOMEONE") -> None:
    known = {r: (n, k) for n, k, r in STUDENTS}
    student_name, klass = known.get(reg_no, (name, "I - A1"))
    student = Student(
        reg_no=reg_no,
        name=student_name,
        class_label=klass,
        school=SCHOOL,
        state="TAMIL NADU",
        coordinator="ARUNA DEVI",
    )
    _, height = A4
    labels._draw_label(pdf, student, 20 * mm, height - 50 * mm, labels.A4_24, guides=True)


def _sheets(pages: list[str | tuple[str, str] | None]) -> bytes:
    """A PDF: a REG NO is a labelled sheet, None a blank continuation sheet,
    ("foreign", text) some other QR."""
    buffer = BytesIO()
    pdf = Canvas(buffer, pagesize=A4)
    _, height = A4
    for page in pages:
        if isinstance(page, tuple):
            labels._draw_qr(pdf, page[1], 20 * mm, height - 50 * mm, 30 * mm)
        elif page is not None:
            _label(pdf, page)
        pdf.setFont("Helvetica", 12)
        pdf.drawString(25 * mm, height - 90 * mm, "The quick brown fox jumps over the lazy dog.")
        pdf.showPage()
    pdf.save()
    return buffer.getvalue()


def _photo(reg_no: str) -> bytes:
    """A phone photo of a labelled sheet: the PDF page rendered to a JPEG."""
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(_sheets([reg_no]))
    image = document[0].render(scale=2).to_pil().convert("RGB")
    buffer = BytesIO()
    image.save(buffer, format="JPEG", quality=85)
    return buffer.getvalue()


async def _send(
    client: AsyncClient,
    contest_id: uuid.UUID,
    student_id: uuid.UUID,
    data: bytes,
    *,
    filename: str = "late.pdf",
    content_type: str = "application/pdf",
    override: bool = False,
) -> Response:
    return await client.post(
        f"/api/evaluations/{contest_id}/students/{student_id}/sheets",
        params={"override": "true"} if override else None,
        files={"file": (filename, data, content_type)},
    )


def _saved(engine: Engine, contest_id: uuid.UUID) -> list[tuple[Entry, list[Sheet]]]:
    with SyncSession(engine) as db:
        entries = list(
            db.execute(
                select(Entry).where(Entry.evaluation_id == contest_id).order_by(Entry.created_at)
            ).scalars()
        )
        return [
            (
                entry,
                list(
                    db.execute(
                        select(Sheet).where(Sheet.entry_id == entry.id).order_by(Sheet.page_number)
                    ).scalars()
                ),
            )
            for entry in entries
        ]


class TestTheRowDecides:
    """No QR labels since December 2026: the row a person chose is whose it is."""

    async def test_an_unlabelled_sheet_is_saved_as_the_students_submission(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        nila = _student_id(sync_engine, contest.id, "ADW1002")

        response = await _send(client, contest.id, nila, _sheets([None, None]))

        assert response.status_code == 200, response.text
        body = response.json()["data"]
        assert body["saved"] is True
        assert body["warning"] is None
        assert body["duplicate"] is False

        [(entry, sheets)] = _saved(sync_engine, contest.id)
        assert entry.student_id == nila
        assert entry.sheet_count == 2
        # A person chose the row: human check says so.
        assert [s.joined_by for s in sheets] == ["person", "person"]
        assert [s.reg_no for s in sheets] == ["ADW1002", "ADW1002"]
        assert all(s.student_id == nila and s.qr_text is None for s in sheets)
        assert batch_source_key(contest.id, entry.batch_id) in store.objects
        assert batch_page_key(contest.id, entry.batch_id, 2, thumb=True) in store.objects
        with SyncSession(sync_engine) as db:
            batch = db.get(UploadBatch, entry.batch_id)
            assert batch is not None and batch.match_by == "row"

    async def test_an_old_label_on_the_sheet_is_not_read(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        nila = _student_id(sync_engine, contest.id, "ADW1002")

        body = (await _send(client, contest.id, nila, _sheets(["ADW1001"]))).json()["data"]

        assert body["saved"] is True
        assert body["warning"] is None
        [(entry, _)] = _saved(sync_engine, contest.id)
        assert entry.student_id == nila

    async def test_a_phone_photo_reads_like_a_scan(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation, module=Module.DRAWING)
        dhanish = _student_id(sync_engine, contest.id, "ADW1001")

        response = await _send(
            client,
            contest.id,
            dhanish,
            _photo("ADW1001"),
            filename="IMG_2041.jpg",
            content_type="image/jpeg",
        )

        assert response.status_code == 200, response.text
        assert response.json()["data"]["saved"] is True
        [(entry, _)] = _saved(sync_engine, contest.id)
        # Kept as a PDF, like every other upload.
        assert store.objects[batch_source_key(contest.id, entry.batch_id)][:5] == b"%PDF-"
        page = store.objects[batch_page_key(contest.id, entry.batch_id, 1)]
        with Image.open(BytesIO(page)) as image:
            assert max(image.size) <= 2339

    async def test_a_second_upload_is_a_duplicate_for_reconcile(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        nila = _student_id(sync_engine, contest.id, "ADW1002")
        await _send(client, contest.id, nila, _sheets(["ADW1002"]))

        again = (await _send(client, contest.id, nila, _sheets(["ADW1002"]))).json()["data"]

        assert again["saved"] is True
        assert again["duplicate"] is True
        assert [e.duplicate for e, _ in _saved(sync_engine, contest.id)] == [False, True]


class TestWhatIsRefused:
    async def test_a_drawing_is_one_page(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation, module=Module.DRAWING)
        nila = _student_id(sync_engine, contest.id, "ADW1002")
        response = await _send(client, contest.id, nila, _sheets(["ADW1002", None]))
        assert response.status_code == 422
        assert "one sheet" in response.json()["detail"]

    async def test_a_file_that_is_neither_a_pdf_nor_a_photo(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        nila = _student_id(sync_engine, contest.id, "ADW1002")
        response = await _send(
            client, contest.id, nila, b"name,class\n", filename="x.csv", content_type="text/csv"
        )
        assert response.status_code == 422
        assert "PDF, or a photo" in response.json()["detail"]

    async def test_a_student_of_another_contest_is_not_found(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        response = await _send(client, contest.id, uuid.uuid4(), _sheets(["ADW1002"]))
        assert response.status_code == 404

    async def test_a_closed_contest_and_a_viewer_are_refused(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        nila = _student_id(sync_engine, contest.id, "ADW1002")
        with SyncSession(sync_engine) as db:
            row = db.get(Evaluation, contest.id)
            assert row is not None
            row.status = EvaluationStatus.FINALISED.value
            row.finalised_at = datetime.now(UTC)
            db.commit()
        assert (await _send(client, contest.id, nila, _sheets(["ADW1002"]))).status_code == 409

        await client.post("/api/auth/logout")
        await signed_in_as(Role.VIEWER)
        assert (await _send(client, contest.id, nila, _sheets(["ADW1002"]))).status_code == 403
