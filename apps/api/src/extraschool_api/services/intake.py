"""Students' files in, sheets and entries out (PT-012, ADR 0011).

**Since December 2026: one file per student, named by register number.**
The client stopped printing QR labels. A school uploads each student's
sheets as one file -- a PDF, or a photo as JPEG or PNG -- named with the
student's register number (`24001.pdf`), and the name is what matches it to
the master (`reg_no_candidates`). One file is one submission, whatever it
holds: every page goes to that student. A name that matches nobody leaves
the file's pages loose, waiting in Entries for a person to assign them; a
second file for a student who already has one is marked duplicate, for
Reconcile to settle, the same rule as before.

The flow:

1. `create_batch` records the upload and signs a URL the browser PUTs the
   file to, straight into storage. Nothing passes through this service.
2. `mark_uploaded` checks the object arrived and queues `read_batch`.
3. `read_batch` reads it a chunk of pages at a time. A photo is first made
   a one-page PDF, so that everything after reads one format. For each page
   it renders an image (pdfium, Chrome's PDF engine), stores the page and a
   thumbnail, and records where it went. Each chunk commits on its own and
   queues the next, so a retry repeats one chunk, never half of one.

**Uploads made before (`match_by = "qr"`).** A batch was a school's scanned
bundle, and each page's QR label said whose it was. A page with our code and
a known REG NO opened a new entry for that student. In a handwriting contest
a page with no code joined the entry opened before it; in a drawing contest
it joined nothing. A code that was not ours, or a REG NO not in the master,
closed whatever was open. That reading is kept for those batches -- a retry
of one still reads it the same way -- but no new upload is read by QR.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from io import BytesIO
from typing import Any

import pypdfium2 as pdfium
import structlog
import zxingcpp
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import (
    BatchStatus,
    Entry,
    MatchBy,
    Reading,
    Sheet,
    UploadBatch,
)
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

#: How a new upload is matched. Every upload since December 2026 is a
#: student's file matched by its name; the labelled-bundle reading is kept
#: for batches made before, and for the tests that still exercise it.
NEW_UPLOADS = MatchBy.FILENAME.value

#: What a student's file may be, by extension, and the type it is stored as.
#: A photo is turned into a one-page PDF when it is read.
UPLOAD_TYPES = {
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
}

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
    content_type = UPLOAD_TYPES.get(_extension(filename))
    if content_type is None:
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            "Upload a PDF, or a photo as JPEG or PNG, named with the student's register number.",
        )
    if size_bytes > MAX_BATCH_BYTES:
        raise ProblemError(
            413,
            ErrorCode.PAYLOAD_TOO_LARGE,
            f"That file is {size_bytes / 1048576:.0f} MB; one upload holds at most "
            f"{MAX_BATCH_BYTES // 1048576} MB.",
        )
    batch = UploadBatch(
        evaluation_id=evaluation_id,
        uploaded_by=uploaded_by,
        filename=filename.strip()[:200],
        match_by=NEW_UPLOADS,
        size_bytes=size_bytes,
        status=BatchStatus.AWAITING_UPLOAD.value,
    )
    db.add(batch)
    await db.flush()
    url = store.upload_url(batch_source_key(evaluation_id, batch.id), content_type=content_type)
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
            409, ErrorCode.CONFLICT, "The file has not arrived in storage. Upload it again."
        )
    if size > MAX_BATCH_BYTES:
        # The signed URL cannot cap the size, so the cap is enforced here,
        # before anything reads the file.
        _fail(batch, f"The file is larger than {MAX_BATCH_BYTES // 1048576} MB.")
        await db.commit()
        return batch

    batch.size_bytes = size
    batch.status = BatchStatus.QUEUED.value
    audit.note(
        db,
        "bundle.uploaded" if batch.match_by == MatchBy.QR.value else "file.uploaded",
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


# ------------------------------------------------------------ file names


def _extension(filename: str) -> str:
    name = filename.strip().lower()
    dot = name.rfind(".")
    return name[dot:] if dot > 0 else ""


#: What a copy adds to a name: "24001 (1)", "24001 copy", "24001-2", "24001_2".
_COPY = re.compile(r"(?:\s*\(\d{1,3}\)|\s*-?\s*copy(?:\s*\d{1,3})?|[\s_-]+\d{1,2})$", re.I)


def reg_no_candidates(filename: str) -> list[str]:
    """The register numbers a file's name could mean, most likely first.

    The name without its extension and outer spaces, then without what a
    copy adds ("24001 (1).pdf", "24001-2.jpg"). Forgiving, but never by
    guessing: each candidate is only a match if the master has it, and the
    name as given is tried first, so a register number that itself ends in
    "-2" still matches itself. Case is ignored by the lookup.
    """
    name = filename.strip()
    dot = name.rfind(".")
    if dot > 0 and name[dot:].lower() in UPLOAD_TYPES:
        name = name[:dot]
    name = " ".join(name.split())
    found: list[str] = []
    while name and name not in found:
        found.append(name)
        trimmed = _COPY.sub("", name).strip()
        if not trimmed or trimmed == name:
            break
        name = trimmed
    return found[:4]


def _as_pdf(data: bytes) -> bytes | None:
    """A photo as a one-page PDF, the size intake renders pages; None if not one."""
    try:
        picture = Image.open(BytesIO(data))
        picture.load()
    except (UnidentifiedImageError, OSError):
        return None
    if picture.format not in ("JPEG", "PNG"):
        return None
    # A phone stores "this way up" as a tag rather than turning the pixels.
    picture = ImageOps.exif_transpose(picture).convert("RGB")
    picture.thumbnail((RENDER_LONG_SIDE, RENDER_LONG_SIDE))
    buffer = BytesIO()
    picture.save(buffer, format="PDF", resolution=RENDER_DPI)
    return buffer.getvalue()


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
    source = batch_source_key(batch.evaluation_id, batch.id)
    data = store.read(source)
    if data[:5] != b"%PDF-":
        # A photo. Kept from here on as the one-page PDF it becomes, so the
        # stored upload is a PDF whichever way it came in.
        converted = _as_pdf(data)
        if converted is None:
            _fail(batch, "The file could not be opened as a PDF, a JPEG or a PNG.")
            await session.commit()
            return
        data = converted
        store.write(source, data, content_type="application/pdf")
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
                "Upload one file per student.",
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
            text = read_qr(image) if batch.match_by == MatchBy.QR.value else None
            pages.append(_Page(number=number, text=text))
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

    if batch.match_by == MatchBy.QR.value:
        await _group(session, batch, evaluation, pages, start)
    else:
        await _by_name(session, batch, evaluation, pages, start)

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


async def _by_name(
    session: AsyncSession,
    batch: UploadBatch,
    evaluation: Evaluation,
    pages: list[_Page],
    start: int,
) -> None:
    """One student's file: every page goes to whoever the file's name is.

    The first chunk decides, and makes the submission; a later chunk of the
    same file finds it again from the page before, so every chunk can be
    run, or re-run, on its own.
    """
    entry: Entry | None = None
    student: Student | None = None
    candidates = reg_no_candidates(batch.filename)
    if start > 1:
        previous = (
            await session.execute(
                select(Sheet).where(Sheet.batch_id == batch.id, Sheet.page_number == start - 1)
            )
        ).scalar_one_or_none()
        if previous is not None and previous.entry_id is not None:
            entry = await session.get(Entry, previous.entry_id)
            if entry is not None:
                student = await session.get(Student, entry.student_id)
    else:
        # Locked, so two files for one child cannot both decide they are
        # the first.
        found = {
            s.reg_no.lower(): s
            for s in (
                await session.execute(
                    select(Student)
                    .where(
                        Student.evaluation_id == evaluation.id,
                        func.lower(Student.reg_no).in_([c.lower() for c in candidates]),
                    )
                    .with_for_update()
                )
            ).scalars()
        }
        student = next((found[c.lower()] for c in candidates if c.lower() in found), None)
        if student is not None:
            had_one = (
                await session.execute(
                    select(func.count())
                    .select_from(Entry)
                    .where(Entry.evaluation_id == evaluation.id, Entry.student_id == student.id)
                )
            ).scalar_one() > 0
            entry = Entry(
                evaluation_id=evaluation.id,
                student_id=student.id,
                folder_id=student.folder_id,
                batch_id=batch.id,
                sheet_count=0,
                duplicate=had_one,
            )
            session.add(entry)
            await session.flush()

    # What a loose page says it is: the name as it would match, so that a
    # student added to the master later picks the file up (rematch_loose).
    named = (candidates[-1] if candidates else batch.filename)[:40]
    for page in pages:
        sheet = Sheet(
            evaluation_id=evaluation.id,
            batch_id=batch.id,
            page_number=page.number,
            image_key=batch_page_key(evaluation.id, batch.id, page.number),
            thumb_key=batch_page_key(evaluation.id, batch.id, page.number, thumb=True),
            reading=Reading.UNKNOWN_STUDENT.value,
            reg_no=named,
        )
        if entry is not None and student is not None:
            sheet.reading = Reading.MATCHED.value
            sheet.reg_no = student.reg_no
            sheet.student_id = student.id
            sheet.entry_id = entry.id
            sheet.joined_by = "filename"
            entry.sheet_count += 1
            batch.matched += 1
        else:
            batch.unknown_student += 1
        session.add(sheet)
    await session.flush()


__all__ = [
    "CHUNK",
    "MAX_BATCH_BYTES",
    "MAX_BATCH_PAGES",
    "MAX_FILES_AT_ONCE",
    "UPLOAD_TYPES",
    "already_uploaded",
    "batch_sheets",
    "create_batch",
    "list_batches",
    "mark_uploaded",
    "object_store_for",
    "read_batch",
    "read_qr",
    "reg_no_candidates",
    "render_scale",
]
