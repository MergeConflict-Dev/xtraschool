"""Entries and loose pages (PT-013).

GET    /evaluations/{id}/entries                 tiles: ?kind&q&sort&page&page_size
GET    /evaluations/{id}/entries/counts          how many of each kind
GET    /evaluations/{id}/entries/{entry}         one submission and its pages
DELETE /evaluations/{id}/entries/{entry}         remove it
POST   /evaluations/{id}/entries/{entry}/keep    keep it, remove the student's others
GET    /evaluations/{id}/sheets/{sheet}          one page
POST   /evaluations/{id}/sheets/{sheet}/assign   give a loose page to a student
DELETE /evaluations/{id}/sheets/{sheet}          throw a loose page away

Images are never served from here (DEVELOPMENT.md): every response that
shows a page carries a presigned GET URL for it, valid for
SIGNED_URL_DOWNLOAD_TTL_SECONDS. The portal refetches before they expire.
"""

from __future__ import annotations

import uuid
from dataclasses import asdict
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from pydantic import BaseModel, ConfigDict

from extraschool_api.api.deps import ObjectStoreDep, Principal, require
from extraschool_api.api.envelope import Acknowledged, Envelope, Page, PageMeta, envelope
from extraschool_api.api.uploads import read_upload
from extraschool_api.db import SessionDep
from extraschool_api.models.intake import Sheet
from extraschool_api.models.student import Student
from extraschool_api.security.permissions import Permission
from extraschool_api.services import entries as service
from extraschool_api.services import student_upload

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.ENTRIES_READ))]
WriteDep = Annotated[Principal, Depends(require(Permission.ENTRIES_WRITE))]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class StudentRef(BaseModel):
    id: uuid.UUID
    name: str
    reg_no: str
    class_label: str
    school: str
    state: str

    @classmethod
    def of(cls, student: Student) -> StudentRef:
        return cls(
            id=student.id,
            name=student.name,
            reg_no=student.reg_no,
            class_label=student.class_label,
            school=student.school,
            state=student.state,
        )


class TileOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    #: matched | duplicate -- a submission; unknown | no_code -- a loose page.
    kind: str
    student_id: uuid.UUID | None
    name: str | None
    #: The student's, or for a loose page what its file's name (or, in a
    #: bundle uploaded before December 2026, its label) said.
    reg_no: str | None
    class_label: str | None
    school: str | None
    state: str | None
    sheet_count: int
    #: The page to show as the tile's picture, and a signed URL for its
    #: thumbnail.
    sheet_id: uuid.UUID
    thumb_url: str
    page_number: int
    batch_id: uuid.UUID
    filename: str
    #: "filename" -- a student's file, matched by its name; "qr" -- a page
    #: of a labelled bundle uploaded before December 2026; "row" -- uploaded
    #: from the student's row.
    match_by: str = "qr"
    created_at: datetime


class EntryCountsOut(BaseModel):
    matched: int
    duplicate: int
    unknown: int
    no_code: int


class PageOut(BaseModel):
    id: uuid.UUID
    page_number: int
    reading: str
    reg_no: str | None
    #: code -- its own label; position -- it followed a labelled page;
    #: person -- somebody assigned it.
    joined_by: str | None
    #: Signed, full size.
    image_url: str


def _page(sheet: Sheet, image_url: str) -> PageOut:
    return PageOut(
        id=sheet.id,
        page_number=sheet.page_number,
        reading=sheet.reading,
        reg_no=sheet.reg_no,
        joined_by=sheet.joined_by,
        image_url=image_url,
    )


class OtherEntryOut(BaseModel):
    id: uuid.UUID
    sheet_count: int
    created_at: datetime


class EntryOut(BaseModel):
    id: uuid.UUID
    student: StudentRef
    sheet_count: int
    duplicate: bool
    batch_id: uuid.UUID
    filename: str
    created_at: datetime
    pages: list[PageOut]
    #: The student's other submissions. Any at all makes this a duplicate.
    others: list[OtherEntryOut]


class SheetDetailOut(BaseModel):
    id: uuid.UUID
    page_number: int
    reading: str
    reg_no: str | None
    qr_text: str | None
    joined_by: str | None
    entry_id: uuid.UUID | None
    batch_id: uuid.UUID
    filename: str
    #: How the upload was matched; see TileOut.match_by.
    match_by: str = "qr"
    #: Pages in the uploaded file. A student's file that matched nobody is
    #: assigned whole, so this is how many pages an assignment moves.
    file_pages: int | None = None
    created_at: datetime
    #: Signed, full size.
    image_url: str
    #: Whose submission the page before this one joined: the likeliest
    #: owner of a loose continuation sheet.
    previous_student: StudentRef | None


class AssignIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    student_id: uuid.UUID


class AssignedOut(BaseModel):
    entry_id: uuid.UUID


class PageReadOut(BaseModel):
    number: int
    #: What the page's QR said, relative to the student it was sent for.
    seen: student_upload.Seen
    reg_no: str | None
    #: The student the label names, when it is someone else in this contest.
    other_name: str | None


class StudentUploadOut(BaseModel):
    #: False when the label disagreed and nothing was kept; send the same
    #: file again with `override=true` to assign it anyway.
    saved: bool
    warning: str | None
    pages: list[PageReadOut]
    entry_id: uuid.UUID | None
    #: The student already had a submission; Reconcile decides which to keep.
    duplicate: bool


# -------------------------------------------------------------------- list


@router.get("/entries", summary="Entries and loose pages", response_model=Page[TileOut])
async def list_entries(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    store: ObjectStoreDep,
    _principal: ReadDep,
    kind: Annotated[service.Kind | None, Query(description="Only this kind of tile.")] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    sort: service.Sort = "newest",
    coordinator: Annotated[
        str | None,
        Query(max_length=200, description="Empty for students with no coordinator."),
    ] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=service.MAX_PAGE_SIZE)] = service.DEFAULT_PAGE_SIZE,
) -> Page[TileOut]:
    rows, total = await service.list_tiles(
        session,
        evaluation_id,
        kind=kind,
        q=q,
        sort=sort,
        page=page,
        page_size=page_size,
        coordinator=coordinator,
    )
    thumbs = await service.sign(store, [row.thumb_key for row in rows])
    return Page[TileOut](
        data=[
            TileOut.model_validate({**asdict(row), "thumb_url": url})
            for row, url in zip(rows, thumbs, strict=True)
        ],
        meta=PageMeta(
            request_id=_rid(request),
            next_cursor=None,
            has_more=(page - 1) * page_size + len(rows) < total,
            total=total,
        ),
    )


@router.get(
    "/entries/counts", summary="How many of each kind", response_model=Envelope[EntryCountsOut]
)
async def entry_counts(
    request: Request, evaluation_id: uuid.UUID, session: SessionDep, _principal: ReadDep
) -> Envelope[EntryCountsOut]:
    return envelope(EntryCountsOut(**await service.counts(session, evaluation_id)), _rid(request))


# ------------------------------------------------------------- submissions


@router.get("/entries/{entry_id}", summary="One submission", response_model=Envelope[EntryOut])
async def get_entry(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    session: SessionDep,
    store: ObjectStoreDep,
    _principal: ReadDep,
) -> Envelope[EntryOut]:
    found = await service.entry_detail(session, evaluation_id, entry_id)
    images = await service.sign(store, [sheet.image_key for sheet in found.sheets])
    return envelope(
        EntryOut(
            id=found.entry.id,
            student=StudentRef.of(found.student),
            sheet_count=found.entry.sheet_count,
            duplicate=bool(found.others),
            batch_id=found.batch.id,
            filename=found.batch.filename,
            created_at=found.entry.created_at,
            pages=[_page(s, url) for s, url in zip(found.sheets, images, strict=True)],
            others=[
                OtherEntryOut(id=o.id, sheet_count=o.sheet_count, created_at=o.created_at)
                for o in found.others
            ],
        ),
        _rid(request),
    )


@router.delete(
    "/entries/{entry_id}", summary="Remove a submission", response_model=Envelope[Acknowledged]
)
async def delete_entry(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    session: SessionDep,
    _principal: WriteDep,
) -> Envelope[Acknowledged]:
    await service.delete_entry(session, evaluation_id, entry_id)
    return envelope(Acknowledged(), _rid(request))


@router.post(
    "/entries/{entry_id}/keep",
    summary="Keep this submission, remove the student's others",
    response_model=Envelope[Acknowledged],
)
async def keep_entry(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    session: SessionDep,
    _principal: WriteDep,
) -> Envelope[Acknowledged]:
    await service.keep_entry(session, evaluation_id, entry_id)
    return envelope(Acknowledged(), _rid(request))


# ------------------------------------------------------------------- pages


@router.get("/sheets/{sheet_id}", summary="One page", response_model=Envelope[SheetDetailOut])
async def get_sheet(
    request: Request,
    evaluation_id: uuid.UUID,
    sheet_id: uuid.UUID,
    session: SessionDep,
    store: ObjectStoreDep,
    _principal: ReadDep,
) -> Envelope[SheetDetailOut]:
    found = await service.sheet_detail(session, evaluation_id, sheet_id)
    sheet = found.sheet
    [image] = await service.sign(store, [sheet.image_key])
    return envelope(
        SheetDetailOut(
            id=sheet.id,
            page_number=sheet.page_number,
            reading=sheet.reading,
            reg_no=sheet.reg_no,
            qr_text=sheet.qr_text,
            joined_by=sheet.joined_by,
            entry_id=sheet.entry_id,
            batch_id=found.batch.id,
            filename=found.batch.filename,
            match_by=found.batch.match_by,
            file_pages=found.batch.pages,
            created_at=sheet.created_at,
            image_url=image,
            previous_student=StudentRef.of(found.previous) if found.previous else None,
        ),
        _rid(request),
    )


@router.post(
    "/sheets/{sheet_id}/assign",
    summary="Give a loose page to a student",
    response_model=Envelope[AssignedOut],
)
async def assign_sheet(
    request: Request,
    evaluation_id: uuid.UUID,
    sheet_id: uuid.UUID,
    body: AssignIn,
    session: SessionDep,
    _principal: WriteDep,
) -> Envelope[AssignedOut]:
    entry = await service.assign_sheet(session, evaluation_id, sheet_id, body.student_id)
    return envelope(AssignedOut(entry_id=entry.id), _rid(request))


@router.delete(
    "/sheets/{sheet_id}", summary="Throw away a loose page", response_model=Envelope[Acknowledged]
)
async def delete_sheet(
    request: Request,
    evaluation_id: uuid.UUID,
    sheet_id: uuid.UUID,
    session: SessionDep,
    _principal: WriteDep,
) -> Envelope[Acknowledged]:
    await service.delete_sheet(session, evaluation_id, sheet_id)
    return envelope(Acknowledged(), _rid(request))


@router.post(
    "/students/{student_id}/sheets",
    summary="Upload one student's sheets",
    response_model=Envelope[StudentUploadOut],
)
async def upload_student_sheets(
    request: Request,
    evaluation_id: uuid.UUID,
    student_id: uuid.UUID,
    session: SessionDep,
    store: ObjectStoreDep,
    principal: WriteDep,
    file: Annotated[UploadFile, File(description="A PDF, or a photo as JPEG or PNG.")],
    override: Annotated[
        bool, Query(description="Assign it to this student even though the label disagrees.")
    ] = False,
) -> Envelope[StudentUploadOut]:
    """A late sheet, a phone photo, a re-scan, sent from the student's row.

    The QR is read as intake reads it. If it names someone else, or no page
    carries this student's label, nothing is saved and `warning` says what
    was read; `override=true` assigns it anyway.
    """
    data = await read_upload(file)
    result = await student_upload.upload_for_student(
        session,
        store,
        evaluation_id,
        student_id,
        filename=file.filename or "upload",
        data=data,
        uploaded_by=principal.user.id,
        override=override,
    )
    return envelope(
        StudentUploadOut(
            saved=result.saved,
            warning=result.warning,
            pages=[
                PageReadOut(number=p.number, seen=p.seen, reg_no=p.reg_no, other_name=p.other_name)
                for p in result.pages
            ],
            entry_id=result.entry_id,
            duplicate=result.duplicate,
        ),
        _rid(request),
    )
