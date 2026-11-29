"""One student's sheets, uploaded from their row (PT-012, by hand).

The scanner's bundle is the normal way in. This is the exception: a sheet
that came late, a photo a coordinator sent on a phone, a page re-scanned
because the first was unreadable. The person has already said whose it is
by choosing the row, so the QR is a check on them, not the decider:

* every page is read as intake reads one;
* if a page carries somebody else's label, or no page carries this
  student's, nothing is saved and the reply says what was read;
* the person may then assign it anyway (`override`). The sheet still
  records what its QR said, and `joined_by = "person"`, so human check can
  see that a person, not the label, put it there.

One file is one submission. A student who already has one gets a second,
marked duplicate, and Reconcile decides which to keep -- the same rule as
two scans of one label in the bundles.

Small and synchronous: one student's pages, read inside the request. The
bundle path, with its signed upload and chunked tasks, is for hundreds.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from io import BytesIO
from typing import Literal

import pypdfium2 as pdfium
import structlog
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.models.evaluation import Module
from extraschool_api.models.intake import BatchStatus, Entry, Reading, Sheet, UploadBatch
from extraschool_api.models.student import Student
from extraschool_api.services import audit
from extraschool_api.services.intake import (
    RENDER_LONG_SIDE,
    THUMB_PX,
    _jpeg,
    _open_contest,
    read_qr,
    render_scale,
)
from extraschool_api.services.labels import parse_payload
from extraschool_api.services.storage import ObjectStore, batch_page_key, batch_source_key

log = structlog.get_logger()

#: A handwriting entry runs to a few sheets; a phone's photos of them, more
#: than this, are a bundle and belong in Entries.
MAX_PAGES = 12

IMAGE_TYPES = {"JPEG", "PNG", "WEBP"}

#: What a page's QR said, relative to the student whose row it was sent from.
Seen = Literal["this_student", "other_student", "unknown_student", "foreign", "no_code"]


@dataclass
class PageRead:
    number: int
    seen: Seen
    reading: str
    text: str | None
    reg_no: str | None = None
    #: The student the label names, when it names someone in this contest.
    other_name: str | None = None
    image: Image.Image | None = field(default=None, repr=False)


@dataclass
class UploadResult:
    saved: bool
    pages: list[PageRead]
    #: Why it was not saved, in words; None when it was.
    warning: str | None = None
    entry_id: uuid.UUID | None = None
    duplicate: bool = False


# ------------------------------------------------------------------ reading


def _pages(data: bytes, filename: str) -> list[Image.Image]:
    """Each page as an image the size intake makes them. A PDF or a photo."""
    if data[:5] == b"%PDF-" or filename.lower().endswith(".pdf"):
        try:
            document = pdfium.PdfDocument(data)
        except pdfium.PdfiumError as exc:
            raise ProblemError(
                422,
                ErrorCode.UNPROCESSABLE,
                "The file could not be opened as a PDF. It may be damaged or password-protected.",
            ) from exc
        try:
            if len(document) == 0:
                raise ProblemError(422, ErrorCode.UNPROCESSABLE, "The PDF has no pages.")
            if len(document) > MAX_PAGES:
                raise ProblemError(
                    422,
                    ErrorCode.UNPROCESSABLE,
                    f"That PDF has {len(document)} pages; one student's upload holds at most "
                    f"{MAX_PAGES}. Upload a bundle from Entries instead.",
                )
            images = []
            for index in range(len(document)):
                page = document[index]
                try:
                    images.append(page.render(scale=render_scale(page)).to_pil())
                finally:
                    page.close()
            return images
        finally:
            document.close()

    try:
        picture = Image.open(BytesIO(data))
        picture.load()
    except (UnidentifiedImageError, OSError) as exc:
        raise ProblemError(
            422, ErrorCode.UNPROCESSABLE, "Upload a PDF, or a photo as JPEG or PNG."
        ) from exc
    if picture.format not in IMAGE_TYPES:
        raise ProblemError(422, ErrorCode.UNPROCESSABLE, "Upload a PDF, or a photo as JPEG or PNG.")
    # A phone stores "this way up" as a tag rather than turning the pixels.
    picture = ImageOps.exif_transpose(picture).convert("RGB")
    picture.thumbnail((RENDER_LONG_SIDE, RENDER_LONG_SIDE))
    return [picture]


def _source_pdf(data: bytes, images: list[Image.Image]) -> bytes:
    """What is kept as the upload: the PDF as sent, or the photo as one."""
    if data[:5] == b"%PDF-":
        return data
    buffer = BytesIO()
    images[0].save(buffer, format="PDF", resolution=200)
    return buffer.getvalue()


def _read(images: list[Image.Image]) -> list[tuple[Image.Image, str | None]]:
    return [(image, read_qr(image)) for image in images]


# ------------------------------------------------------------------- saving


async def upload_for_student(
    db: AsyncSession,
    store: ObjectStore,
    evaluation_id: uuid.UUID,
    student_id: uuid.UUID,
    *,
    filename: str,
    data: bytes,
    uploaded_by: uuid.UUID,
    override: bool = False,
) -> UploadResult:
    evaluation = await _open_contest(db, evaluation_id)
    student = (
        await db.execute(
            select(Student)
            .where(Student.id == student_id, Student.evaluation_id == evaluation_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if student is None:
        raise not_found("That student")

    images = await run_in_threadpool(_pages, data, filename)
    if evaluation.module == Module.DRAWING.value and len(images) > 1:
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            f"A drawing is one sheet, and that file has {len(images)} pages. "
            "Upload the one page that is this student's drawing.",
        )
    read = await run_in_threadpool(_read, images)

    pages = await _classify(db, evaluation_id, student, read)
    warning = _warning(student, pages)
    if warning is not None and not override:
        return UploadResult(saved=False, pages=pages, warning=warning)

    entry, duplicate = await _save(
        db,
        store,
        evaluation_id,
        student,
        pages,
        filename,
        data,
        images,
        uploaded_by,
        overridden=warning is not None,
    )
    log.info(
        "student_sheets_uploaded",
        evaluation_id=str(evaluation_id),
        student_id=str(student.id),
        pages=len(pages),
        overridden=warning is not None,
        duplicate=duplicate,
    )
    return UploadResult(saved=True, pages=pages, entry_id=entry.id, duplicate=duplicate)


async def _classify(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    student: Student,
    read: list[tuple[Image.Image, str | None]],
) -> list[PageRead]:
    parsed = [parse_payload(text) if text else None for _, text in read]
    others = {
        fields["reg_no"].lower()
        for fields in parsed
        if fields and fields["reg_no"].lower() != student.reg_no.lower()
    }
    names: dict[str, str] = {}
    if others:
        found = await db.execute(
            select(Student.reg_no, Student.name).where(
                Student.evaluation_id == evaluation_id, func.lower(Student.reg_no).in_(others)
            )
        )
        names = {reg_no.lower(): name for reg_no, name in found.all()}

    pages: list[PageRead] = []
    for number, ((image, text), fields) in enumerate(zip(read, parsed, strict=True), start=1):
        if text is None:
            page = PageRead(number, "no_code", Reading.NO_CODE.value, None)
        elif fields is None:
            page = PageRead(number, "foreign", Reading.FOREIGN.value, text)
        elif fields["reg_no"].lower() == student.reg_no.lower():
            page = PageRead(number, "this_student", Reading.MATCHED.value, text, student.reg_no)
        elif fields["reg_no"].lower() in names:
            page = PageRead(
                number,
                "other_student",
                Reading.MATCHED.value,
                text,
                fields["reg_no"],
                other_name=names[fields["reg_no"].lower()],
            )
        else:
            page = PageRead(
                number, "unknown_student", Reading.UNKNOWN_STUDENT.value, text, fields["reg_no"]
            )
        page.image = image
        pages.append(page)
    return pages


def _warning(student: Student, pages: list[PageRead]) -> str | None:
    """Why a person should look again, or None when the label agrees."""
    other = next((p for p in pages if p.seen == "other_student"), None)
    if other is not None:
        return (
            f"The label on page {other.number} is {other.reg_no} {other.other_name}, "
            f"not {student.reg_no} {student.name}."
        )
    unknown = next((p for p in pages if p.seen == "unknown_student"), None)
    if unknown is not None:
        return (
            f"The label on page {unknown.number} is {unknown.reg_no}, "
            "which is nobody in this contest's master."
        )
    if not any(p.seen == "this_student" for p in pages):
        if any(p.seen == "foreign" for p in pages):
            return "The QR code on this sheet is not one of our labels."
        return f"No label was found on the sheet to check against {student.reg_no}."
    return None


def _joined_by(page: PageRead, overridden: bool) -> str:
    """How human check is told the page got here.

    Its own label: "code". An unlabelled continuation sheet behind this
    student's labelled one: "position", as in a bundle. Anything a person
    assigned over the label's objection: "person".
    """
    if page.seen == "this_student":
        return "code"
    if page.seen == "no_code" and not overridden:
        return "position"
    return "person"


async def _save(
    db: AsyncSession,
    store: ObjectStore,
    evaluation_id: uuid.UUID,
    student: Student,
    pages: list[PageRead],
    filename: str,
    data: bytes,
    images: list[Image.Image],
    uploaded_by: uuid.UUID,
    *,
    overridden: bool,
) -> tuple[Entry, bool]:
    def count(*seen: Seen) -> int:
        return sum(1 for p in pages if p.seen in seen)

    now = datetime.now(UTC)
    batch = UploadBatch(
        evaluation_id=evaluation_id,
        uploaded_by=uploaded_by,
        filename=(filename.strip() or "upload")[:200],
        size_bytes=len(data),
        status=BatchStatus.DONE.value,
        pages=len(pages),
        pages_read=len(pages),
        matched=count("this_student", "other_student"),
        no_code=count("no_code"),
        unknown_student=count("unknown_student"),
        foreign=count("foreign"),
        attached=0,
        finished_at=now,
    )
    db.add(batch)
    await db.flush()

    source = await run_in_threadpool(_source_pdf, data, images)
    store.write(batch_source_key(evaluation_id, batch.id), source, content_type="application/pdf")
    for page in pages:
        assert page.image is not None
        full, thumb = await run_in_threadpool(
            lambda image=page.image: (_jpeg(image), _jpeg(image, longest=THUMB_PX))
        )
        store.write(
            batch_page_key(evaluation_id, batch.id, page.number), full, content_type="image/jpeg"
        )
        store.write(
            batch_page_key(evaluation_id, batch.id, page.number, thumb=True),
            thumb,
            content_type="image/jpeg",
        )

    duplicate = (
        await db.execute(
            select(func.count())
            .select_from(Entry)
            .where(Entry.evaluation_id == evaluation_id, Entry.student_id == student.id)
        )
    ).scalar_one() > 0
    entry = Entry(
        evaluation_id=evaluation_id,
        student_id=student.id,
        folder_id=student.folder_id,
        batch_id=batch.id,
        sheet_count=len(pages),
        duplicate=duplicate,
    )
    db.add(entry)
    await db.flush()

    audit.note(
        db,
        "sheets.assigned_against_label" if overridden else "sheets.uploaded",
        evaluation_id=evaluation_id,
        target=f"{student.name} ({student.reg_no})",
        file=filename,
        pages=len(pages),
        labels=[f"page {p.number}: {p.reg_no or p.seen}" for p in pages if p.seen != "this_student"]
        or None,
        duplicate=duplicate or None,
    )
    for page in pages:
        db.add(
            Sheet(
                evaluation_id=evaluation_id,
                batch_id=batch.id,
                page_number=page.number,
                image_key=batch_page_key(evaluation_id, batch.id, page.number),
                thumb_key=batch_page_key(evaluation_id, batch.id, page.number, thumb=True),
                reading=page.reading,
                qr_text=page.text[:500] if page.text else None,
                reg_no=page.reg_no,
                student_id=student.id,
                entry_id=entry.id,
                joined_by=_joined_by(page, overridden),
            )
        )
    await db.commit()
    return entry, duplicate


__all__ = ["MAX_PAGES", "PageRead", "UploadResult", "upload_for_student"]
