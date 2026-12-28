"""Entries: what the scans made, and putting it right (PT-013).

The list is two kinds of thing on one screen, because that is how the
operator thinks of the pile:

* **submissions** -- an `Entry`, one student's sheets. `matched` when the
  student has one; `duplicate` when they have more than one (the sheet
  scanned twice, or two children given one label), all of them, so a
  person can compare and keep one.
* **loose pages** -- a `Sheet` that joined nobody. `unknown` when its label
  names a REG NO the master does not have; `no_code` when it has no label
  of ours at all.

The actions are the ones that page needs: remove a submission, keep one of
a student's duplicates, give a loose page to a student, and throw away a
loose page that is nothing (a blank, a cover sheet).

Every write locks the student row first, the same lock the reader takes
when it makes entries (intake._group), so a batch being read and a person
reconciling cannot both decide a student has one submission.

Removing deletes the database rows, not the page images: storage is cheap,
and an image nobody points at harms nothing.

**Images.** DEVELOPMENT.md: zero images proxied through the API. The tiles
and pages carry presigned GET URLs instead, signed together for the page
being shown (`sign`) -- each signature is a call to IAM, so they go out at
once rather than one after another.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

import structlog
from sqlalchemy import (
    String,
    case,
    cast,
    delete,
    exists,
    func,
    literal,
    null,
    or_,
    select,
    true,
    union_all,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased
from starlette.concurrency import run_in_threadpool

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import Entry, MatchBy, Reading, Sheet, UploadBatch
from extraschool_api.models.student import Student
from extraschool_api.services import audit
from extraschool_api.services.storage import ObjectStore

log = structlog.get_logger()

Kind = Literal["matched", "duplicate", "unknown", "no_code"]
KINDS: tuple[Kind, ...] = ("matched", "duplicate", "unknown", "no_code")
Sort = Literal["newest", "oldest", "name", "school"]
SORTS: tuple[Sort, ...] = ("newest", "oldest", "name", "school")

#: Twenty-four tiles: four rows of six on a laptop, which is what PT-014
#: asks for, and the most a person compares at a glance.
DEFAULT_PAGE_SIZE = 24
MAX_PAGE_SIZE = 96


@dataclass(frozen=True)
class Row:
    """One tile: a submission or a loose page."""

    id: uuid.UUID
    kind: Kind
    student_id: uuid.UUID | None
    name: str | None
    reg_no: str | None
    class_label: str | None
    school: str | None
    state: str | None
    sheet_count: int
    #: The page whose thumbnail stands for the tile: a submission's coded
    #: sheet, or the loose page itself.
    sheet_id: uuid.UUID
    thumb_key: str
    page_number: int
    batch_id: uuid.UUID
    filename: str
    #: How the upload was matched: "filename" for a student's file, "qr"
    #: for a labelled bundle uploaded before December 2026.
    match_by: str
    created_at: datetime


# ------------------------------------------------------------------ queries


def _rows(evaluation_id: uuid.UUID) -> Any:
    """Every tile in a contest, as one subquery: submissions then loose pages."""
    first = (
        select(
            Sheet.id.label("sheet_id"),
            Sheet.thumb_key.label("thumb_key"),
            Sheet.page_number.label("page_number"),
        )
        .where(Sheet.entry_id == Entry.id)
        .order_by(case((Sheet.joined_by == "code", 0), else_=1), Sheet.page_number)
        .limit(1)
        .lateral("first_sheet")
    )
    per_student = func.count().over(partition_by=Entry.student_id)
    submissions = (
        select(
            Entry.id.label("id"),
            case((per_student > 1, literal("duplicate")), else_=literal("matched")).label("kind"),
            Entry.student_id.label("student_id"),
            Student.name.label("name"),
            Student.reg_no.label("reg_no"),
            Student.class_label.label("class_label"),
            Student.school.label("school"),
            Student.state.label("state"),
            Entry.sheet_count.label("sheet_count"),
            first.c.sheet_id,
            first.c.thumb_key,
            first.c.page_number,
            Entry.batch_id.label("batch_id"),
            UploadBatch.filename.label("filename"),
            UploadBatch.match_by.label("match_by"),
            Entry.created_at.label("created_at"),
        )
        .select_from(Entry)
        .join(first, true())
        .join(Student, Student.id == Entry.student_id)
        .join(UploadBatch, UploadBatch.id == Entry.batch_id)
        .where(Entry.evaluation_id == evaluation_id)
    )
    text = cast(null(), String)
    # A student's file that matched nobody is one tile, however many pages
    # it has: its first loose page stands for it, and assigning it moves
    # them all (assign_sheet). A labelled bundle's loose pages are a tile
    # each, as they always were -- each may be a different child's.
    others = aliased(Sheet)
    loose_in_file = (
        select(func.count())
        .where(others.batch_id == Sheet.batch_id, others.entry_id.is_(None))
        .correlate(Sheet)
        .scalar_subquery()
    )
    earlier_loose = (
        exists()
        .where(
            others.batch_id == Sheet.batch_id,
            others.entry_id.is_(None),
            others.page_number < Sheet.page_number,
        )
        .correlate(Sheet)
    )
    by_name = UploadBatch.match_by == MatchBy.FILENAME.value
    loose = (
        select(
            Sheet.id.label("id"),
            case(
                (Sheet.reading == Reading.UNKNOWN_STUDENT.value, literal("unknown")),
                else_=literal("no_code"),
            ).label("kind"),
            cast(null(), UUID(as_uuid=True)).label("student_id"),
            text.label("name"),
            Sheet.reg_no.label("reg_no"),
            text.label("class_label"),
            text.label("school"),
            text.label("state"),
            case((by_name, loose_in_file), else_=literal(1)).label("sheet_count"),
            Sheet.id.label("sheet_id"),
            Sheet.thumb_key.label("thumb_key"),
            Sheet.page_number.label("page_number"),
            Sheet.batch_id.label("batch_id"),
            UploadBatch.filename.label("filename"),
            UploadBatch.match_by.label("match_by"),
            Sheet.created_at.label("created_at"),
        )
        .join(UploadBatch, UploadBatch.id == Sheet.batch_id)
        .where(
            Sheet.evaluation_id == evaluation_id,
            Sheet.entry_id.is_(None),
            or_(~by_name, ~earlier_loose),
        )
    )
    return union_all(submissions, loose).subquery("tiles")


def _like(q: str) -> str:
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


async def list_tiles(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    *,
    kind: Kind | None,
    q: str | None,
    sort: Sort,
    page: int,
    page_size: int,
    coordinator: str | None = None,
) -> tuple[list[Row], int]:
    """One page of tiles and how many match, for a numbered pager."""
    await _contest(db, evaluation_id)
    tiles = _rows(evaluation_id)
    stmt = select(tiles)
    if kind is not None:
        stmt = stmt.where(tiles.c.kind == kind)
    if coordinator is not None:
        # Loose pages have no student yet, so no coordinator: they drop out.
        stmt = stmt.where(
            tiles.c.student_id.in_(
                select(Student.id).where(
                    Student.coordinator.is_(None)
                    if coordinator == ""
                    else Student.coordinator == coordinator
                )
            )
        )
    if q:
        pattern = _like(q.strip())
        stmt = stmt.where(
            or_(
                tiles.c.name.ilike(pattern, escape="\\"),
                tiles.c.reg_no.ilike(pattern, escape="\\"),
                tiles.c.school.ilike(pattern, escape="\\"),
                tiles.c.filename.ilike(pattern, escape="\\"),
            )
        )

    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    order = {
        "newest": (tiles.c.created_at.desc(), tiles.c.page_number, tiles.c.id),
        "oldest": (tiles.c.created_at, tiles.c.page_number, tiles.c.id),
        "name": (tiles.c.name.asc().nulls_last(), tiles.c.created_at, tiles.c.id),
        "school": (
            tiles.c.school.asc().nulls_last(),
            tiles.c.name.asc().nulls_last(),
            tiles.c.id,
        ),
    }[sort]
    result = await db.execute(stmt.order_by(*order).offset((page - 1) * page_size).limit(page_size))
    return [Row(**row._asdict()) for row in result.all()], total


async def counts(db: AsyncSession, evaluation_id: uuid.UUID) -> dict[str, int]:
    """How many tiles of each kind, for the segment buttons."""
    await _contest(db, evaluation_id)
    tiles = _rows(evaluation_id)
    grouped = await db.execute(select(tiles.c.kind, func.count()).group_by(tiles.c.kind))
    found: dict[str, int] = {}
    for kind, count in grouped.all():
        found[kind] = count
    return {kind: int(found.get(kind, 0)) for kind in KINDS}


# ------------------------------------------------------------------- detail


@dataclass(frozen=True)
class EntryDetail:
    entry: Entry
    student: Student
    batch: UploadBatch
    sheets: list[Sheet]
    #: The student's other submissions: more than none means a duplicate.
    others: list[Entry]


async def entry_detail(
    db: AsyncSession, evaluation_id: uuid.UUID, entry_id: uuid.UUID
) -> EntryDetail:
    await _contest(db, evaluation_id)
    entry = await _entry(db, evaluation_id, entry_id)
    student = await db.get(Student, entry.student_id)
    batch = await db.get(UploadBatch, entry.batch_id)
    assert student is not None and batch is not None
    sheets = list(
        (
            await db.execute(
                select(Sheet)
                .where(Sheet.entry_id == entry.id)
                .order_by(Sheet.batch_id, Sheet.page_number)
            )
        ).scalars()
    )
    others = list(
        (
            await db.execute(
                select(Entry)
                .where(
                    Entry.evaluation_id == evaluation_id,
                    Entry.student_id == entry.student_id,
                    Entry.id != entry.id,
                )
                .order_by(Entry.created_at)
            )
        ).scalars()
    )
    return EntryDetail(entry=entry, student=student, batch=batch, sheets=sheets, others=others)


@dataclass(frozen=True)
class SheetDetail:
    sheet: Sheet
    batch: UploadBatch
    #: Whose submission the page before this one went to. For a loose page
    #: it is the likeliest owner: a continuation sheet whose labelled sheet
    #: was unreadable still follows it in the scan.
    previous: Student | None


async def sheet_detail(
    db: AsyncSession, evaluation_id: uuid.UUID, sheet_id: uuid.UUID
) -> SheetDetail:
    await _contest(db, evaluation_id)
    sheet = await _sheet(db, evaluation_id, sheet_id)
    batch = await db.get(UploadBatch, sheet.batch_id)
    assert batch is not None
    previous = (
        await db.execute(
            select(Student)
            .join(Entry, Entry.student_id == Student.id)
            .join(Sheet, Sheet.entry_id == Entry.id)
            .where(Sheet.batch_id == sheet.batch_id, Sheet.page_number == sheet.page_number - 1)
        )
    ).scalar_one_or_none()
    return SheetDetail(sheet=sheet, batch=batch, previous=previous)


async def sign(store: ObjectStore, keys: list[str]) -> list[str]:
    """Presigned GET URLs for these objects, signed concurrently.

    Each signature is a round trip to IAM (storage.GcsObjectStore._sign), so
    a page of 24 tiles signed one after another would be the slowest part
    of the request. Together they cost about one.
    """
    signed = await asyncio.gather(*(run_in_threadpool(store.download_url, key) for key in keys))
    return [url.url for url in signed]


# ------------------------------------------------------------------- writes


async def delete_entry(db: AsyncSession, evaluation_id: uuid.UUID, entry_id: uuid.UUID) -> None:
    """Remove a submission and its sheets."""
    await _open(db, evaluation_id)
    entry = await _entry(db, evaluation_id, entry_id)
    await _lock(db, entry.student_id)
    audit.note(
        db,
        "submission.removed",
        evaluation_id=evaluation_id,
        target=await audit.student_of(db, entry.id),
        pages=entry.sheet_count,
    )
    await _drop(db, entry)
    await _settle(db, evaluation_id, entry.student_id)
    await db.commit()
    log.info("entry_removed", entry_id=str(entry_id), student_id=str(entry.student_id))


async def keep_entry(db: AsyncSession, evaluation_id: uuid.UUID, entry_id: uuid.UUID) -> Entry:
    """Keep this submission and remove the student's others."""
    await _open(db, evaluation_id)
    entry = await _entry(db, evaluation_id, entry_id)
    await _lock(db, entry.student_id)
    others = (
        await db.execute(
            select(Entry).where(
                Entry.evaluation_id == evaluation_id,
                Entry.student_id == entry.student_id,
                Entry.id != entry.id,
            )
        )
    ).scalars()
    removed = 0
    for other in others:
        await _drop(db, other)
        removed += 1
    entry.duplicate = False
    audit.note(
        db,
        "submission.kept",
        evaluation_id=evaluation_id,
        target=await audit.student_of(db, entry.id),
        removed=removed,
    )
    await db.commit()
    log.info("entry_kept", entry_id=str(entry_id), removed=removed)
    return entry


async def delete_sheet(db: AsyncSession, evaluation_id: uuid.UUID, sheet_id: uuid.UUID) -> None:
    """Throw away a loose page: a blank, a cover sheet, a test scan."""
    await _open(db, evaluation_id)
    sheet = await _sheet(db, evaluation_id, sheet_id)
    if sheet.entry_id is not None:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            "That page is part of a student's submission. Remove the submission instead.",
        )
    audit.note(
        db,
        "page.removed",
        evaluation_id=evaluation_id,
        target=f"page {sheet.page_number}",
        reading=sheet.reading,
        reg_no=sheet.reg_no,
    )
    await db.delete(sheet)
    await db.commit()
    log.info("sheet_removed", sheet_id=str(sheet_id))


async def assign_sheet(
    db: AsyncSession, evaluation_id: uuid.UUID, sheet_id: uuid.UUID, student_id: uuid.UUID
) -> Entry:
    """Give a loose page -- or a whole unmatched file -- to a student.

    A student's file whose name matched nobody goes whole: every loose page
    of it becomes one submission, marked duplicate if the student already
    had one, because one file is one submission.

    A page of a labelled bundle (uploaded before December 2026) goes alone.
    Handwriting: it joins the student's submission if they have one -- a
    continuation sheet that lost its place -- and starts one if not.
    Drawing: a drawing is one sheet, so it is always a submission of its
    own, marked duplicate if the student already had one.
    """
    evaluation = await _open(db, evaluation_id)
    sheet = await _sheet(db, evaluation_id, sheet_id)
    if sheet.entry_id is not None:
        raise ProblemError(
            409, ErrorCode.CONFLICT, "That page already belongs to a student's submission."
        )
    student = await _lock(db, student_id)
    if student is None or student.evaluation_id != evaluation_id:
        raise not_found("That student")
    batch = await db.get(UploadBatch, sheet.batch_id)
    whole_file = batch is not None and batch.match_by == MatchBy.FILENAME.value

    pages = [sheet]
    if whole_file:
        pages = list(
            (
                await db.execute(
                    select(Sheet)
                    .where(Sheet.batch_id == sheet.batch_id, Sheet.entry_id.is_(None))
                    .order_by(Sheet.page_number)
                    .with_for_update()
                )
            ).scalars()
        )

    existing = list(
        (
            await db.execute(
                select(Entry)
                .where(Entry.evaluation_id == evaluation_id, Entry.student_id == student.id)
                .order_by(Entry.created_at.desc())
            )
        ).scalars()
    )
    if existing and evaluation.module == Module.HANDWRITING.value and not whole_file:
        entry = existing[0]
        entry.sheet_count += 1
    else:
        entry = Entry(
            evaluation_id=evaluation_id,
            student_id=student.id,
            folder_id=student.folder_id,
            batch_id=sheet.batch_id,
            sheet_count=len(pages),
            duplicate=bool(existing),
        )
        db.add(entry)
        await db.flush()

    for page in pages:
        page.entry_id = entry.id
        page.student_id = student.id
        page.joined_by = "person"
    audit.note(
        db,
        "file.assigned" if whole_file else "page.assigned",
        evaluation_id=evaluation_id,
        target=f"{student.name} ({student.reg_no})",
        file=batch.filename if whole_file and batch is not None else None,
        pages=len(pages) if whole_file else None,
        page=None if whole_file else sheet.page_number,
        label=None if whole_file else (sheet.reg_no or sheet.reading),
    )
    await db.commit()
    log.info("sheet_assigned", sheet_id=str(sheet_id), entry_id=str(entry.id), pages=len(pages))
    return entry


# ------------------------------------------------------------------ helpers


async def _contest(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await db.get(Evaluation, evaluation_id)
    if evaluation is None:
        raise not_found("That contest")
    return evaluation


async def _open(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await _contest(db, evaluation_id)
    if evaluation.status != EvaluationStatus.OPEN.value:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            f"{evaluation.name} is {evaluation.status}. Reopen it to change its entries.",
        )
    return evaluation


async def _entry(db: AsyncSession, evaluation_id: uuid.UUID, entry_id: uuid.UUID) -> Entry:
    entry = (
        await db.execute(
            select(Entry).where(Entry.id == entry_id, Entry.evaluation_id == evaluation_id)
        )
    ).scalar_one_or_none()
    if entry is None:
        raise not_found("That submission")
    return entry


async def _sheet(db: AsyncSession, evaluation_id: uuid.UUID, sheet_id: uuid.UUID) -> Sheet:
    sheet = (
        await db.execute(
            select(Sheet).where(Sheet.id == sheet_id, Sheet.evaluation_id == evaluation_id)
        )
    ).scalar_one_or_none()
    if sheet is None:
        raise not_found("That page")
    return sheet


async def _lock(db: AsyncSession, student_id: uuid.UUID) -> Student | None:
    return (
        await db.execute(select(Student).where(Student.id == student_id).with_for_update())
    ).scalar_one_or_none()


async def _drop(db: AsyncSession, entry: Entry) -> None:
    await db.execute(delete(Sheet).where(Sheet.entry_id == entry.id))
    await db.delete(entry)
    await db.flush()


async def _settle(db: AsyncSession, evaluation_id: uuid.UUID, student_id: uuid.UUID) -> None:
    """A student left with one submission no longer has a duplicate."""
    left = list(
        (
            await db.execute(
                select(Entry).where(
                    Entry.evaluation_id == evaluation_id, Entry.student_id == student_id
                )
            )
        ).scalars()
    )
    if len(left) == 1:
        left[0].duplicate = False


__all__ = [
    "DEFAULT_PAGE_SIZE",
    "KINDS",
    "MAX_PAGE_SIZE",
    "SORTS",
    "EntryDetail",
    "Row",
    "SheetDetail",
    "assign_sheet",
    "counts",
    "delete_entry",
    "delete_sheet",
    "entry_detail",
    "keep_entry",
    "list_tiles",
    "sheet_detail",
    "sign",
]
