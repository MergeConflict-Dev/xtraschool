"""Scanned batches in, sheets and entries out (PT-012, ADR 0011).

The client scans a bundle -- usually one school -- into **one PDF**. That
file is the batch, and its page order is the scan order. ADR 0011 worried
at length about scan order surviving the upload, because separate images
uploaded four at a time arrive in any order; a PDF cannot reorder its own
pages, so that worry is settled by the format.

The flow:

1. `create_batch` records the batch and signs a URL the browser PUTs the
   PDF to, straight into storage. Nothing passes through this service.
2. `mark_uploaded` checks the object arrived and queues `read_batch`.
3. `read_batch` reads the PDF a chunk of pages at a time. For each page it
   renders an image (pdfium, Chrome's PDF engine), looks for a QR code
   (zxing-cpp), stores the page and a thumbnail, and records what it
   found. Each chunk commits on its own and queues the next, so a retry
   repeats one chunk, never half of one, and a long batch never meets a
   request timeout.

**Grouping (ADR 0011).** A page with our code and a known REG NO opens a
new entry for that student. In a handwriting contest, a page with no code
joins the entry opened before it; in a drawing contest it joins nothing,
because a drawing is one sheet. A code that is not ours, or a REG NO not in
the master, *closes* whatever was open: the uncoded pages after it most
likely belong to that unknown child, and attaching them to the previous
one would put one child's work under another's name. Anything that joins
nothing waits for reconcile (PT-015), where a person assigns it.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from io import BytesIO
from typing import Any

import pypdfium2 as pdfium
import structlog
import zxingcpp
from PIL import Image
from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import BatchStatus, Entry, Reading, Sheet, UploadBatch
from extraschool_api.models.student import Student
from extraschool_api.services import audit
from extraschool_api.services.labels import parse_payload
from extraschool_api.services.storage import (
    ObjectStore,
    SignedUrl,
    batch_page_key,
    batch_source_key,
    build_object_store,
)
from extraschool_api.services.tasks import TaskQueue, build_queue, task
from extraschool_api.settings import Settings

log = structlog.get_logger()

#: A school's bundle at 300 dpi is tens of megabytes. The ceiling is set by
#: the reader, which holds the PDF in memory on an instance of 1 GiB.
MAX_BATCH_BYTES = 200 * 1024 * 1024
MAX_BATCH_PAGES = 600

#: Files the portal sends from one choice. Schools that scan one PDF per
#: child send hundreds; a choice of a hundred is about an hour's sending on
#: a school connection, short enough to watch through and to resend after
#: a dropped connection. The portal refuses a larger choice before sending
#: anything; this side caps the check that runs before it.
MAX_FILES_AT_ONCE = 100

#: A batch whose file arrived. A failed one is not counted -- it may be sent
#: again -- and nor is one whose PUT never finished.
_ARRIVED = (BatchStatus.QUEUED.value, BatchStatus.READING.value, BatchStatus.DONE.value)

#: Pages per task. Small enough that a retry costs little and a chunk ends
#: well inside any timeout; large enough that the PDF is not fetched from
#: storage once a page.
CHUNK = 25

#: The page image is what the AI and the human checker see later. 200 dpi
#: keeps a drawing's detail and is about 1650 x 2340 px for A4; it is also
#: plenty for the QR, whose modules come out at four pixels or more.
RENDER_DPI = 200
#: The long side of a rendered page, whatever size the PDF claims: A4 at
#: RENDER_DPI. Scanners write the page size from the image's DPI tag, and
#: the client's samples claimed 63 x 88 cm for an A4 sheet scanned at about
#: 215 dpi -- rendered "at 200 dpi" that is 5000 x 7000 pixels, a second
#: and 100 MB a page for detail the scan never had. Sizing by pixels gives
#: every page the same image whatever its tag says.
RENDER_LONG_SIDE = round(297 / 25.4 * RENDER_DPI)
THUMB_PX = 320
JPEG_QUALITY = 82


# --------------------------------------------------------------- the store

_store: ObjectStore | None = None


def object_store_for(settings: Settings) -> ObjectStore:
    """The bucket, for code that runs outside a request.

    A task handler has no request, so it cannot use the dependency that the
    routes do. Built once per process, lazily, for the same reason that
    dependency is. Tests replace this function.
    """
    global _store
    if _store is None:
        _store = build_object_store(settings)
    return _store


# ----------------------------------------------------------------- batches


async def _open_contest(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await db.get(Evaluation, evaluation_id)
    if evaluation is None:
        raise not_found("That contest")
    if evaluation.status != EvaluationStatus.OPEN.value:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            f"{evaluation.name} is {evaluation.status}. Reopen it to upload sheets.",
        )
    return evaluation


async def _batch(db: AsyncSession, evaluation_id: uuid.UUID, batch_id: uuid.UUID) -> UploadBatch:
    batch = (
        await db.execute(
            select(UploadBatch).where(
                UploadBatch.id == batch_id, UploadBatch.evaluation_id == evaluation_id
            )
        )
    ).scalar_one_or_none()
    if batch is None:
        raise not_found("That upload")
    return batch


async def create_batch(
    db: AsyncSession,
    store: ObjectStore,
    evaluation_id: uuid.UUID,
    *,
    filename: str,
    size_bytes: int,
    uploaded_by: uuid.UUID,
) -> tuple[UploadBatch, SignedUrl]:
    await _open_contest(db, evaluation_id)
    if not filename.lower().endswith(".pdf"):
        raise ProblemError(422, ErrorCode.UNPROCESSABLE, "Upload the scanner's PDF.")
    if size_bytes > MAX_BATCH_BYTES:
        raise ProblemError(
            413,
            ErrorCode.PAYLOAD_TOO_LARGE,
            f"That PDF is {size_bytes / 1048576:.0f} MB; one upload holds at most "
            f"{MAX_BATCH_BYTES // 1048576} MB. Scan the bundle in two parts.",
        )
    batch = UploadBatch(
        evaluation_id=evaluation_id,
        uploaded_by=uploaded_by,
        filename=filename.strip()[:200],
        size_bytes=size_bytes,
        status=BatchStatus.AWAITING_UPLOAD.value,
    )
    db.add(batch)
    await db.flush()
    url = store.upload_url(
        batch_source_key(evaluation_id, batch.id), content_type="application/pdf"
    )
    await db.commit()
    await db.refresh(batch)
    return batch, url


async def mark_uploaded(
    db: AsyncSession,
    store: ObjectStore,
    queue: TaskQueue,
    evaluation_id: uuid.UUID,
    batch_id: uuid.UUID,
) -> UploadBatch:
    """The browser says the PUT finished. Check, then queue the reader.

    Idempotent: a second call for a batch already queued or read changes
    nothing, so a retried request from a flaky connection is harmless.
    """
    batch = await _batch(db, evaluation_id, batch_id)
    if batch.status != BatchStatus.AWAITING_UPLOAD.value:
        return batch

    size = store.size(batch_source_key(evaluation_id, batch_id))
    if size is None:
        raise ProblemError(
            409, ErrorCode.CONFLICT, "The PDF has not arrived in storage. Upload it again."
        )
    if size > MAX_BATCH_BYTES:
        # The signed URL cannot cap the size, so the cap is enforced here,
        # before anything reads the file.
        _fail(batch, f"The PDF is larger than {MAX_BATCH_BYTES // 1048576} MB.")
        await db.commit()
        return batch

    batch.size_bytes = size
    batch.status = BatchStatus.QUEUED.value
    audit.note(
        db,
        "bundle.uploaded",
        evaluation_id=evaluation_id,
        target=batch.filename,
        megabytes=round(size / 1048576, 1),
    )
    await db.commit()
    await queue.enqueue(
        "read_batch", {"batch_id": str(batch_id), "start": 1}, key=f"read_batch:{batch_id}:1"
    )
    await db.refresh(batch)
    return batch


async def already_uploaded(
    db: AsyncSession, evaluation_id: uuid.UUID, files: list[tuple[str, int]]
) -> list[UploadBatch]:
    """Of these files, the ones this contest already has: same name, same size.

    Asked by the portal before it sends a choice of files, so that sending
    the same folder again after a dropped connection sends only what is
    missing, instead of giving every child already sent a second entry.
    Name and size together: a re-scan under the same name is a different
    size, and is sent.

    A bundle still being read counts. A finished one counts only while some
    of its pages are still in the contest: once every submission from it is
    removed -- a wrong scan, a test run -- the same file may be sent again.
    """
    wanted = {(filename.strip()[:200], size) for filename, size in files}
    if not wanted:
        return []
    rows = await db.execute(
        select(UploadBatch)
        .where(
            UploadBatch.evaluation_id == evaluation_id,
            UploadBatch.status.in_(_ARRIVED),
            UploadBatch.filename.in_({name for name, _size in wanted}),
            or_(
                UploadBatch.status != BatchStatus.DONE.value,
                exists().where(Sheet.batch_id == UploadBatch.id),
            ),
        )
        .order_by(UploadBatch.created_at)
    )
    first: dict[tuple[str, int], UploadBatch] = {}
    for batch in rows.scalars():
        key = (batch.filename, batch.size_bytes)
        if key in wanted:
            first.setdefault(key, batch)
    return list(first.values())


def _fail(batch: UploadBatch, reason: str) -> None:
    batch.status = BatchStatus.FAILED.value
    batch.error = reason
    batch.finished_at = datetime.now(UTC)
    log.warning("batch_failed", batch_id=str(batch.id), reason=reason)


async def list_batches(db: AsyncSession, evaluation_id: uuid.UUID) -> list[UploadBatch]:
    rows = await db.execute(
        select(UploadBatch)
        .where(UploadBatch.evaluation_id == evaluation_id)
        .order_by(UploadBatch.created_at.desc())
        .limit(200)
    )
    return list(rows.scalars())


async def batch_sheets(
    db: AsyncSession, evaluation_id: uuid.UUID, batch_id: uuid.UUID
) -> tuple[UploadBatch, list[tuple[Sheet, str | None]]]:
    """A batch and every page in it, with the student each page went to."""
    batch = await _batch(db, evaluation_id, batch_id)
    rows = await db.execute(
        select(Sheet, Student.name)
        .outerjoin(Entry, Entry.id == Sheet.entry_id)
        .outerjoin(Student, Student.id == Entry.student_id)
        .where(Sheet.batch_id == batch_id)
        .order_by(Sheet.page_number)
    )
    return batch, [(row[0], row[1]) for row in rows.all()]


# ----------------------------------------------------------------- reading


def read_qr(image: Image.Image) -> str | None:
    """The page's QR text, preferring one of ours if there are several.

    zxing finds a code anywhere on the page at any angle, so a sheet fed
    upside down still reads.
    """
    found = zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode)
    texts = [code.text for code in found if code.text]
    if not texts:
        return None
    for text in texts:
        if parse_payload(text) is not None:
            return text
    return texts[0]


def render_scale(page: pdfium.PdfPage) -> float:
    """Points-to-pixels for this page, so its long side is RENDER_LONG_SIDE."""
    width, height = page.get_size()
    return RENDER_LONG_SIDE / max(width, height, 1.0)


def _jpeg(image: Image.Image, *, longest: int | None = None) -> bytes:
    picture = image.convert("RGB")
    if longest is not None:
        picture.thumbnail((longest, longest))
    buffer = BytesIO()
    picture.save(buffer, format="JPEG", quality=JPEG_QUALITY)
    return buffer.getvalue()


@dataclass
class _Page:
    number: int
    text: str | None


async def _entry_open_before(
    db: AsyncSession, batch: UploadBatch, module: str, start: int
) -> Entry | None:
    """The submission an uncoded page at `start` would join.

    Read back from the previous page rather than carried between tasks, so
    every chunk can be run, or re-run, on its own.
    """
    if start == 1 or module != Module.HANDWRITING.value:
        return None
    previous = (
        await db.execute(
            select(Sheet).where(Sheet.batch_id == batch.id, Sheet.page_number == start - 1)
        )
    ).scalar_one_or_none()
    if previous is None or previous.entry_id is None:
        return None
    return await db.get(Entry, previous.entry_id)


@task("read_batch")
async def read_batch(session: AsyncSession, payload: dict[str, Any], settings: Settings) -> None:
    batch_id = uuid.UUID(str(payload["batch_id"]))
    start = int(payload.get("start", 1))
    batch = await session.get(UploadBatch, batch_id, with_for_update=True)
    if batch is None or batch.status in (BatchStatus.DONE.value, BatchStatus.FAILED.value):
        return
    if batch.pages_read >= start:
        return  # this chunk was read already; a duplicate delivery
    evaluation = await session.get(Evaluation, batch.evaluation_id)
    assert evaluation is not None

    store = object_store_for(settings)
    data = store.read(batch_source_key(batch.evaluation_id, batch.id))
    try:
        document = pdfium.PdfDocument(data)
    except pdfium.PdfiumError:
        _fail(
            batch, "The file could not be opened as a PDF. It may be damaged or password-protected."
        )
        await session.commit()
        return

    try:
        total = len(document)
        if total == 0:
            _fail(batch, "The PDF has no pages.")
            await session.commit()
            return
        if total > MAX_BATCH_PAGES:
            _fail(
                batch,
                f"The PDF has {total} pages; one upload holds at most {MAX_BATCH_PAGES}. "
                "Scan the bundle in parts.",
            )
            await session.commit()
            return

        batch.pages = total
        batch.status = BatchStatus.READING.value
        end = min(total, start + CHUNK - 1)

        pages: list[_Page] = []
        for number in range(start, end + 1):
            page = document[number - 1]
            try:
                image = page.render(scale=render_scale(page)).to_pil()
            finally:
                page.close()
            pages.append(_Page(number=number, text=read_qr(image)))
            store.write(
                batch_page_key(batch.evaluation_id, batch.id, number),
                _jpeg(image),
                content_type="image/jpeg",
            )
            store.write(
                batch_page_key(batch.evaluation_id, batch.id, number, thumb=True),
                _jpeg(image, longest=THUMB_PX),
                content_type="image/jpeg",
            )
    finally:
        document.close()

    await _group(session, batch, evaluation, pages, start)

    batch.pages_read = end
    if end >= total:
        batch.status = BatchStatus.DONE.value
        batch.finished_at = datetime.now(UTC)
    await session.commit()
    log.info("batch_chunk_read", batch_id=str(batch.id), start=start, end=end, pages=total)

    if end < total:
        queue = build_queue(settings, session)
        await queue.enqueue(
            "read_batch",
            {"batch_id": str(batch.id), "start": end + 1},
            key=f"read_batch:{batch.id}:{end + 1}",
        )


async def _group(
    session: AsyncSession,
    batch: UploadBatch,
    evaluation: Evaluation,
    pages: list[_Page],
    start: int,
) -> None:
    """Turn what was read into sheets and entries, by ADR 0011's rule."""
    module = evaluation.module
    parsed = {page.number: parse_payload(page.text) if page.text else None for page in pages}
    reg_nos = {fields["reg_no"].lower() for fields in parsed.values() if fields}

    students: dict[str, Student] = {}
    already: set[uuid.UUID] = set()
    if reg_nos:
        # Locked, so two batches holding the same child's sheet cannot both
        # decide it is the first.
        found = await session.execute(
            select(Student)
            .where(Student.evaluation_id == evaluation.id, func.lower(Student.reg_no).in_(reg_nos))
            .with_for_update()
        )
        students = {student.reg_no.lower(): student for student in found.scalars()}
        if students:
            already = set(
                (
                    await session.execute(
                        select(Entry.student_id).where(
                            Entry.evaluation_id == evaluation.id,
                            Entry.student_id.in_([s.id for s in students.values()]),
                        )
                    )
                ).scalars()
            )

    open_entry = await _entry_open_before(session, batch, module, start)
    for page in pages:
        sheet = Sheet(
            evaluation_id=evaluation.id,
            batch_id=batch.id,
            page_number=page.number,
            image_key=batch_page_key(evaluation.id, batch.id, page.number),
            thumb_key=batch_page_key(evaluation.id, batch.id, page.number, thumb=True),
            qr_text=page.text[:500] if page.text else None,
            reading=Reading.NO_CODE.value,
        )
        fields = parsed[page.number]

        if page.text is None:
            batch.no_code += 1
            if open_entry is not None:
                sheet.entry_id = open_entry.id
                sheet.joined_by = "position"
                open_entry.sheet_count += 1
                batch.attached += 1
        elif fields is None:
            sheet.reading = Reading.FOREIGN.value
            batch.foreign += 1
            open_entry = None
        else:
            sheet.reg_no = fields["reg_no"]
            student = students.get(fields["reg_no"].lower())
            if student is None:
                sheet.reading = Reading.UNKNOWN_STUDENT.value
                batch.unknown_student += 1
                open_entry = None
            else:
                entry = Entry(
                    evaluation_id=evaluation.id,
                    student_id=student.id,
                    folder_id=student.folder_id,
                    batch_id=batch.id,
                    sheet_count=1,
                    duplicate=student.id in already,
                )
                session.add(entry)
                await session.flush()
                already.add(student.id)
                sheet.reading = Reading.MATCHED.value
                sheet.student_id = student.id
                sheet.entry_id = entry.id
                sheet.joined_by = "code"
                batch.matched += 1
                open_entry = entry if module == Module.HANDWRITING.value else None
        session.add(sheet)
    await session.flush()


__all__ = [
    "CHUNK",
    "MAX_BATCH_BYTES",
    "MAX_BATCH_PAGES",
    "MAX_FILES_AT_ONCE",
    "already_uploaded",
    "batch_sheets",
    "create_batch",
    "list_batches",
    "mark_uploaded",
    "object_store_for",
    "read_batch",
    "read_qr",
    "render_scale",
]
