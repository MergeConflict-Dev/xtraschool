"""Scanned bundles read by their QR labels (PT-012, ADR 0011).

Since December 2026 every new upload is one student's file, matched by its
name (test_filename_uploads.py). The labelled-bundle reading these tests
cover is kept for the batches uploaded before that, so here a new upload is
made a bundle again (`qr_bundles`).

The PDFs here are built the way a scanner would see a bundle: front sheets
carrying a real label from PT-010, continuation sheets carrying nothing,
the odd foreign QR, a sheet fed upside down. They go through the real
reader -- pdfium renders them, zxing reads the codes -- because a reader
that is mocked is a reader nobody has tested.

The one thing replaced is storage, with an in-memory bucket: the signed URL
and the browser's PUT are SH-017's and are tested there.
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
from httpx import AsyncClient, Response
from openpyxl import Workbook
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import Entry, Sheet
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import intake, labels
from extraschool_api.services.storage import SignedUrl, batch_source_key

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

SCHOOL = "ACHYUTA PUBLIC SCHOOL, DINDIGUL"


# ------------------------------------------------------------------ storage


@dataclass
class MemoryStore:
    """A bucket in a dict. Signs nothing; the browser's PUT is a test's job."""

    objects: dict[str, bytes] = field(default_factory=dict)
    content_types: dict[str, str] = field(default_factory=dict)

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
        self.content_types[key] = content_type


@pytest.fixture
def store(app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> MemoryStore:
    memory = MemoryStore()
    app.state.object_store = memory
    monkeypatch.setattr(intake, "object_store_for", lambda _settings: memory)
    return memory


@pytest.fixture(autouse=True)
def qr_bundles(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(intake, "NEW_UPLOADS", "qr")


# ------------------------------------------------------------- the master


def _master(rows: list[tuple[str, str, str]]) -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.append(["NAME", "CLASS", "SCHOOL", "REG NO", "COORDINATOR", "STATE"])
    for name, klass, reg_no in rows:
        sheet.append([name, klass, SCHOOL, reg_no, "ARUNA DEVI", "TAMIL NADU"])
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


STUDENTS = [
    ("DHANISH A", "I - A1", "ADW1001"),
    ("NILA S", "I - A1", "ADW1002"),
    ("RIYA K", "II - A1", "ADW1003"),
]


async def _contest(
    client: AsyncClient,
    signed_in_as: SignIn,
    make_evaluation: MakeEvaluation,
    *,
    module: Module = Module.HANDWRITING,
) -> Evaluation:
    contest = make_evaluation(
        "Handwriting 2026" if module is Module.HANDWRITING else "Drawing 2026", module=module
    )
    await signed_in_as(Role.ORGANISER)
    response = await client.post(
        f"/api/evaluations/{contest.id}/master",
        files={"file": ("master.xlsx", _master(STUDENTS), "application/octet-stream")},
    )
    assert response.status_code == 200, response.text
    return contest


# ----------------------------------------------------------------- the scan

Page = str | None | tuple[str, str]


def _scan(pages: list[Page]) -> bytes:
    """A scanned bundle as a PDF.

    A REG NO is a front sheet with that student's real label stuck at the
    top. None is a continuation sheet: lines of writing, no code.
    ("foreign", text) carries some other QR; ("upside-down", reg_no) is a
    front sheet fed the wrong way up.
    """
    known = {reg_no: (name, klass) for name, klass, reg_no in STUDENTS}
    buffer = BytesIO()
    pdf = Canvas(buffer, pagesize=A4)
    width, height = A4

    def label(reg_no: str) -> None:
        name, klass = known.get(reg_no, ("NOT IN THE MASTER", "I - A1"))
        student = Student(
            reg_no=reg_no,
            name=name,
            class_label=klass,
            school=SCHOOL,
            state="TAMIL NADU",
            coordinator="ARUNA DEVI",
        )
        labels._draw_label(pdf, student, 20 * mm, height - 50 * mm, labels.A4_24, guides=True)

    for page in pages:
        if isinstance(page, tuple) and page[0] == "upside-down":
            pdf.saveState()
            pdf.translate(width, height)
            pdf.rotate(180)
            label(page[1])
            pdf.restoreState()
        elif isinstance(page, tuple):
            labels._draw_qr(pdf, page[1], 20 * mm, height - 50 * mm, 30 * mm)
        elif page is not None:
            label(page)
        pdf.setFont("Helvetica", 12)
        for line in range(12):
            pdf.drawString(
                25 * mm,
                height - (80 + line * 12) * mm,
                "The quick brown fox jumps over the lazy dog.",
            )
        pdf.showPage()
    pdf.save()
    return buffer.getvalue()


async def _upload(
    client: AsyncClient,
    store: MemoryStore,
    contest_id: uuid.UUID,
    pdf: bytes,
    filename: str = "school.pdf",
) -> Response:
    """The portal's three steps, with the PUT done by hand."""
    created = await client.post(
        f"/api/evaluations/{contest_id}/batches",
        json={"filename": filename, "size_bytes": len(pdf)},
    )
    assert created.status_code == 201, created.text
    batch_id = created.json()["data"]["batch"]["id"]
    store.objects[batch_source_key(contest_id, uuid.UUID(batch_id))] = pdf
    return await client.post(f"/api/evaluations/{contest_id}/batches/{batch_id}/uploaded")


async def _detail(client: AsyncClient, contest_id: uuid.UUID, batch_id: str) -> dict[str, Any]:
    response = await client.get(f"/api/evaluations/{contest_id}/batches/{batch_id}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _entries(engine: Engine, contest_id: uuid.UUID) -> dict[str, list[Entry]]:
    with SyncSession(engine) as db:
        rows = db.execute(
            select(Student.reg_no, Entry)
            .join(Entry, Entry.student_id == Student.id)
            .where(Entry.evaluation_id == contest_id)
        ).all()
        found: dict[str, list[Entry]] = {}
        for reg_no, entry in rows:
            found.setdefault(reg_no, []).append(entry)
        return found


# -------------------------------------------------------------------- tests


class TestReadingAPage:
    def test_our_label_is_read_off_a_rendered_page(self) -> None:
        import pypdfium2 as pdfium

        document = pdfium.PdfDocument(_scan(["ADW1001", None]))
        first = document[0].render(scale=intake.render_scale(document[0])).to_pil()
        second = document[1].render(scale=intake.render_scale(document[1])).to_pil()
        text = intake.read_qr(first)
        assert text is not None and text.startswith("ES1|ADW1001|DHANISH A|")
        assert intake.read_qr(second) is None

    def test_a_page_is_sized_by_its_pixels_not_the_size_it_claims(self) -> None:
        """The client's scanner writes a 215 dpi A4 scan as a 63 x 88 cm page.
        Rendered "at 200 dpi" that was 5000 x 7000 pixels and a second a
        page; it must come out the size of any other A4 page."""
        import pypdfium2 as pdfium
        from PIL import Image

        buffer = BytesIO()
        Image.new("RGB", (1800, 2540), "white").save(buffer, "PDF", resolution=72)
        page = pdfium.PdfDocument(buffer.getvalue())[0]
        _, height = page.get_size()
        assert height / 72 * 25.4 > 800  # what the scanner claimed, in mm

        image = page.render(scale=intake.render_scale(page)).to_pil()
        assert max(image.size) == intake.RENDER_LONG_SIDE


class TestHandwriting:
    async def test_uncoded_sheets_join_the_student_before_them(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        pdf = _scan(["ADW1001", None, None, "ADW1002", None, "ADW9999", None, "ADW1003"])

        response = await _upload(client, store, contest.id, pdf)
        assert response.status_code == 200, response.text
        batch = await _detail(client, contest.id, response.json()["data"]["id"])

        summary = batch["batch"]
        assert summary["status"] == "done"
        assert (summary["pages"], summary["pages_read"]) == (8, 8)
        assert (
            summary["matched"],
            summary["no_code"],
            summary["attached"],
            summary["unknown_student"],
        ) == (3, 4, 3, 1)

        sheets = {sheet["page_number"]: sheet for sheet in batch["sheets"]}
        assert [sheets[n]["student_name"] for n in range(1, 9)] == [
            "DHANISH A",
            "DHANISH A",
            "DHANISH A",
            "NILA S",
            "NILA S",
            None,  # a REG NO nobody has
            None,  # ...so the page after it is not given to Nila
            "RIYA K",
        ]
        assert [sheets[n]["joined_by"] for n in (1, 2, 4, 5)] == [
            "code",
            "position",
            "code",
            "position",
        ]
        assert sheets[6]["reading"] == "unknown_student" and sheets[6]["reg_no"] == "ADW9999"

        entries = _entries(sync_engine, contest.id)
        assert {reg: [e.sheet_count for e in found] for reg, found in entries.items()} == {
            "ADW1001": [3],
            "ADW1002": [2],
            "ADW1003": [1],
        }
        # Every page stored, with a thumbnail, for the screens after this.
        pages = [key for key in store.objects if "/pages/" in key]
        assert len(pages) == 16
        assert all(store.content_types[key] == "image/jpeg" for key in pages)

    async def test_a_page_with_nothing_open_before_it_is_left_for_reconcile(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        response = await _upload(client, store, contest.id, _scan([None, "ADW1001"]))
        batch = await _detail(client, contest.id, response.json()["data"]["id"])
        assert batch["sheets"][0]["student_name"] is None
        assert batch["batch"]["attached"] == 0

    async def test_a_foreign_code_closes_the_open_submission(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        pdf = _scan(["ADW1001", ("foreign", "https://example.com/menu"), None])
        response = await _upload(client, store, contest.id, pdf)
        batch = await _detail(client, contest.id, response.json()["data"]["id"])

        assert [s["reading"] for s in batch["sheets"]] == ["matched", "foreign", "no_code"]
        assert batch["sheets"][2]["student_name"] is None
        assert batch["sheets"][1]["qr_text"] == "https://example.com/menu"

    async def test_a_sheet_fed_upside_down_still_reads(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        response = await _upload(client, store, contest.id, _scan([("upside-down", "ADW1002")]))
        batch = await _detail(client, contest.id, response.json()["data"]["id"])
        assert batch["sheets"][0]["student_name"] == "NILA S"

    async def test_grouping_holds_across_chunk_boundaries(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """Each chunk is its own task. A continuation sheet that starts a
        chunk has to find the submission opened in the previous one."""
        monkeypatch.setattr(intake, "CHUNK", 2)
        contest = await _contest(client, signed_in_as, make_evaluation)
        response = await _upload(
            client, store, contest.id, _scan(["ADW1001", None, None, None, "ADW1002"])
        )

        batch = await _detail(client, contest.id, response.json()["data"]["id"])
        assert batch["batch"]["status"] == "done"
        entries = _entries(sync_engine, contest.id)
        assert (entries["ADW1001"][0].sheet_count, entries["ADW1002"][0].sheet_count) == (4, 1)


class TestDrawing:
    async def test_a_drawing_is_one_sheet_and_nothing_attaches(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation, module=Module.DRAWING)
        response = await _upload(client, store, contest.id, _scan(["ADW1001", None, "ADW1002"]))
        batch = await _detail(client, contest.id, response.json()["data"]["id"])

        assert batch["batch"]["attached"] == 0
        assert batch["sheets"][1]["student_name"] is None
        assert {reg: e[0].sheet_count for reg, e in _entries(sync_engine, contest.id).items()} == {
            "ADW1001": 1,
            "ADW1002": 1,
        }


class TestDuplicates:
    async def test_a_student_scanned_twice_is_flagged_not_dropped(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        await _upload(client, store, contest.id, _scan(["ADW1001"]))
        await _upload(
            client, store, contest.id, _scan(["ADW1001", "ADW1001"]), filename="again.pdf"
        )

        flags = [entry.duplicate for entry in _entries(sync_engine, contest.id)["ADW1001"]]
        assert sorted(flags) == [False, True, True]


class TestWhatCanGoWrong:
    async def test_the_reader_waits_for_the_file(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        created = await client.post(
            f"/api/evaluations/{contest.id}/batches", json={"filename": "a.pdf", "size_bytes": 10}
        )
        batch_id = created.json()["data"]["batch"]["id"]

        response = await client.post(f"/api/evaluations/{contest.id}/batches/{batch_id}/uploaded")
        assert response.status_code == 409
        assert "has not arrived" in response.json()["detail"]

    async def test_saying_uploaded_twice_reads_once(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        response = await _upload(client, store, contest.id, _scan(["ADW1001"]))
        batch_id = response.json()["data"]["id"]

        again = await client.post(f"/api/evaluations/{contest.id}/batches/{batch_id}/uploaded")
        assert again.status_code == 200
        with SyncSession(sync_engine) as db:
            assert len(db.execute(select(Sheet)).scalars().all()) == 1

    async def test_a_file_that_is_not_a_pdf_fails_with_a_reason(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        response = await _upload(client, store, contest.id, b"%PDF-1.4 this is not really a pdf")
        batch = await _detail(client, contest.id, response.json()["data"]["id"])
        assert batch["batch"]["status"] == "failed"
        assert "could not be opened as a PDF" in batch["batch"]["error"]

    async def test_too_many_pages_fails_with_a_reason(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(intake, "MAX_BATCH_PAGES", 2)
        contest = await _contest(client, signed_in_as, make_evaluation)
        response = await _upload(client, store, contest.id, _scan(["ADW1001", None, None]))
        batch = await _detail(client, contest.id, response.json()["data"]["id"])
        assert batch["batch"]["status"] == "failed"
        assert "at most 2" in batch["batch"]["error"]

    async def test_only_a_pdf_or_a_photo_is_accepted_and_only_up_to_the_limit(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        url = f"/api/evaluations/{contest.id}/batches"
        for refused in ("scan.docx", "scan.heic", "scan"):
            assert (
                await client.post(url, json={"filename": refused, "size_bytes": 10})
            ).status_code == 422, refused
        for taken in ("scan.jpg", "scan.JPEG", "scan.png"):
            assert (
                await client.post(url, json={"filename": taken, "size_bytes": 10})
            ).status_code == 201, taken
        too_big = await client.post(
            url, json={"filename": "scan.pdf", "size_bytes": intake.MAX_BATCH_BYTES + 1}
        )
        assert too_big.status_code == 413

    async def test_a_closed_contest_takes_no_uploads(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = make_evaluation(status=EvaluationStatus.FINALISED)
        await signed_in_as(Role.ORGANISER)
        response = await client.post(
            f"/api/evaluations/{contest.id}/batches", json={"filename": "a.pdf", "size_bytes": 10}
        )
        assert response.status_code == 409

    async def test_a_viewer_may_watch_but_not_upload(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.VIEWER)
        assert (await client.get(f"/api/evaluations/{contest.id}/batches")).status_code == 200
        response = await client.post(
            f"/api/evaluations/{contest.id}/batches", json={"filename": "a.pdf", "size_bytes": 10}
        )
        assert response.status_code == 403


class TestSendingAgain:
    """Sending the same folder twice sends only what is missing."""

    async def test_a_file_that_arrived_is_known_by_its_name_and_size(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        arrived = _scan(["ADW1001"])
        await _upload(client, store, contest.id, arrived, filename="ADW1001.pdf")
        await _upload(client, store, contest.id, b"not a pdf", filename="broken.pdf")
        await client.post(
            f"/api/evaluations/{contest.id}/batches",
            json={"filename": "never-sent.pdf", "size_bytes": 10},
        )
        other = make_evaluation("Drawing 2026", module=Module.DRAWING)
        elsewhere = _scan([None])
        await _upload(client, store, other.id, elsewhere, filename="elsewhere.pdf")

        response = await client.post(
            f"/api/evaluations/{contest.id}/batches/already",
            json={
                "files": [
                    {"filename": "ADW1001.pdf", "size_bytes": len(arrived)},
                    # A re-scan under the same name is a different file.
                    {"filename": "ADW1001.pdf", "size_bytes": len(arrived) + 1},
                    # Failed, so it may be sent again.
                    {"filename": "broken.pdf", "size_bytes": 9},
                    # Created, but the file never arrived.
                    {"filename": "never-sent.pdf", "size_bytes": 10},
                    # Another contest's.
                    {"filename": "elsewhere.pdf", "size_bytes": len(elsewhere)},
                    {"filename": "new.pdf", "size_bytes": 99},
                ]
            },
        )

        assert response.status_code == 200, response.text
        found = response.json()["data"]
        assert [(f["filename"], f["size_bytes"]) for f in found] == [("ADW1001.pdf", len(arrived))]
        assert found[0]["uploaded_at"]
        # The same file is found in the contest it was sent to.
        there = await client.post(
            f"/api/evaluations/{other.id}/batches/already",
            json={"files": [{"filename": "elsewhere.pdf", "size_bytes": len(elsewhere)}]},
        )
        assert len(there.json()["data"]) == 1

    async def test_a_file_whose_submissions_were_all_removed_may_be_sent_again(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        one, two = _scan(["ADW1001"]), _scan(["ADW1001", "ADW1002"])
        await _upload(client, store, contest.id, one, filename="one.pdf")
        await _upload(client, store, contest.id, two, filename="two.pdf")
        url = f"/api/evaluations/{contest.id}/batches/already"
        files = {
            "files": [
                {"filename": "one.pdf", "size_bytes": len(one)},
                {"filename": "two.pdf", "size_bytes": len(two)},
            ]
        }

        def known() -> list[str]:
            return [f["filename"] for f in response.json()["data"]]

        response = await client.post(url, json=files)
        assert known() == ["one.pdf", "two.pdf"]

        def entry(reg_no: str, filename: str) -> uuid.UUID:
            with SyncSession(sync_engine) as db:
                return db.execute(
                    select(Entry.id)
                    .join(Student, Student.id == Entry.student_id)
                    .join(intake.UploadBatch, intake.UploadBatch.id == Entry.batch_id)
                    .where(
                        Entry.evaluation_id == contest.id,
                        Student.reg_no == reg_no,
                        intake.UploadBatch.filename == filename,
                    )
                ).scalar_one()

        # Every submission from one.pdf removed: it may be sent again.
        removed = await client.delete(
            f"/api/evaluations/{contest.id}/entries/{entry('ADW1001', 'one.pdf')}"
        )
        assert removed.status_code == 200, removed.text
        # One of two.pdf's removed: the other is still here, so it is not.
        removed = await client.delete(
            f"/api/evaluations/{contest.id}/entries/{entry('ADW1001', 'two.pdf')}"
        )
        assert removed.status_code == 200, removed.text

        response = await client.post(url, json=files)
        assert known() == ["two.pdf"]
        again = await _upload(client, store, contest.id, one, filename="one.pdf")
        assert again.status_code == 200, again.text
        assert len(_entries(sync_engine, contest.id)["ADW1001"]) == 1

    async def test_a_hundred_files_at_most_and_only_for_an_uploader(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        url = f"/api/evaluations/{contest.id}/batches/already"

        def files(count: int) -> dict[str, Any]:
            return {"files": [{"filename": f"{i}.pdf", "size_bytes": 1} for i in range(count)]}

        assert (await client.post(url, json=files(intake.MAX_FILES_AT_ONCE))).status_code == 200
        too_many = await client.post(url, json=files(intake.MAX_FILES_AT_ONCE + 1))
        assert too_many.status_code == 422

        await signed_in_as(Role.VIEWER)
        assert (await client.post(url, json=files(1))).status_code == 403
