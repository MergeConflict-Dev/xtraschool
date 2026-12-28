"""Uploading scanned batches (PT-012).

POST /evaluations/{id}/batches                 -> a batch and a signed PUT
(browser PUTs the PDF to storage)
POST /evaluations/{id}/batches/{batch}/uploaded -> queue the reader
POST /evaluations/{id}/batches/already         -> which of these files are in
GET  /evaluations/{id}/batches                 -> progress, for polling
GET  /evaluations/{id}/batches/{batch}         -> every page and its fate
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, ConfigDict, Field

from extraschool_api.api.deps import ObjectStoreDep, Principal, TaskQueueDep, require
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.db import SessionDep
from extraschool_api.models.intake import UploadBatch
from extraschool_api.security.permissions import Permission
from extraschool_api.services import intake as service

router = APIRouter(prefix="/evaluations/{evaluation_id}/batches", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.ENTRIES_READ))]
WriteDep = Annotated[Principal, Depends(require(Permission.ENTRIES_WRITE))]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class BatchOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    filename: str
    #: "filename" -- a student's file, matched by its name (every upload
    #: since December 2026); "qr" -- a labelled bundle from before;
    #: "row" -- sheets uploaded from a student's row.
    match_by: str = "qr"
    size_bytes: int
    status: str
    pages: int | None
    pages_read: int
    matched: int
    no_code: int
    attached: int
    unknown_student: int
    foreign: int
    error: str | None
    created_at: datetime
    finished_at: datetime | None

    @classmethod
    def of(cls, batch: UploadBatch) -> BatchOut:
        return cls.model_validate(batch)


class BatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    filename: str = Field(min_length=1, max_length=200)
    size_bytes: int = Field(gt=0)


class UploadOut(BaseModel):
    url: str
    #: Headers the PUT must carry, or storage refuses the signature.
    headers: dict[str, str]
    expires_at: datetime


class NewBatchOut(BaseModel):
    batch: BatchOut
    upload: UploadOut


class FileIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    filename: str = Field(min_length=1, max_length=200)
    size_bytes: int = Field(gt=0)


class FilesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    files: list[FileIn] = Field(min_length=1, max_length=service.MAX_FILES_AT_ONCE)


class AlreadyOut(BaseModel):
    """A file the contest already has, and when it was sent."""

    filename: str
    size_bytes: int
    uploaded_at: datetime


class SheetOut(BaseModel):
    page_number: int
    reading: str
    reg_no: str | None
    qr_text: str | None
    #: Whose submission the page joined, if any.
    student_name: str | None
    #: "code" -- its own QR; "position" -- it followed a coded page.
    joined_by: str | None


class BatchDetailOut(BaseModel):
    batch: BatchOut
    sheets: list[SheetOut]


@router.post(
    "",
    summary="Start uploading a scanned PDF",
    status_code=status.HTTP_201_CREATED,
    response_model=Envelope[NewBatchOut],
)
async def create_batch(
    request: Request,
    evaluation_id: uuid.UUID,
    body: BatchIn,
    session: SessionDep,
    store: ObjectStoreDep,
    principal: WriteDep,
) -> Envelope[NewBatchOut]:
    batch, signed = await service.create_batch(
        session,
        store,
        evaluation_id,
        filename=body.filename,
        size_bytes=body.size_bytes,
        uploaded_by=principal.user.id,
    )
    return envelope(
        NewBatchOut(
            batch=BatchOut.of(batch),
            upload=UploadOut(
                url=signed.url, headers=signed.required_headers, expires_at=signed.expires_at
            ),
        ),
        _rid(request),
    )


@router.post(
    "/{batch_id}/uploaded",
    summary="The PDF is in storage: read it",
    response_model=Envelope[BatchOut],
)
async def mark_uploaded(
    request: Request,
    evaluation_id: uuid.UUID,
    batch_id: uuid.UUID,
    session: SessionDep,
    store: ObjectStoreDep,
    queue: TaskQueueDep,
    _principal: WriteDep,
) -> Envelope[BatchOut]:
    batch = await service.mark_uploaded(session, store, queue, evaluation_id, batch_id)
    return envelope(BatchOut.of(batch), _rid(request))


@router.post(
    "/already",
    summary="Which of these PDFs this contest already has",
    response_model=Envelope[list[AlreadyOut]],
)
async def already_uploaded(
    request: Request,
    evaluation_id: uuid.UUID,
    body: FilesIn,
    session: SessionDep,
    _principal: WriteDep,
) -> Envelope[list[AlreadyOut]]:
    """Asked before a choice of files is sent; a match is skipped, not sent twice.

    A file matches one that arrived before with the same name and size. A
    failed upload does not count, so it can be sent again; nor does one
    whose submissions have all been removed.
    """
    batches = await service.already_uploaded(
        session, evaluation_id, [(file.filename, file.size_bytes) for file in body.files]
    )
    return envelope(
        [
            AlreadyOut(
                filename=batch.filename, size_bytes=batch.size_bytes, uploaded_at=batch.created_at
            )
            for batch in batches
        ],
        _rid(request),
    )


@router.get("", summary="Uploaded batches", response_model=Envelope[list[BatchOut]])
async def list_batches(
    request: Request, evaluation_id: uuid.UUID, session: SessionDep, _principal: ReadDep
) -> Envelope[list[BatchOut]]:
    batches = await service.list_batches(session, evaluation_id)
    return envelope([BatchOut.of(batch) for batch in batches], _rid(request))


@router.get(
    "/{batch_id}", summary="One batch, page by page", response_model=Envelope[BatchDetailOut]
)
async def get_batch(
    request: Request,
    evaluation_id: uuid.UUID,
    batch_id: uuid.UUID,
    session: SessionDep,
    _principal: ReadDep,
) -> Envelope[BatchDetailOut]:
    batch, sheets = await service.batch_sheets(session, evaluation_id, batch_id)
    return envelope(
        BatchDetailOut(
            batch=BatchOut.of(batch),
            sheets=[
                SheetOut(
                    page_number=sheet.page_number,
                    reading=sheet.reading,
                    reg_no=sheet.reg_no,
                    qr_text=sheet.qr_text,
                    student_name=name,
                    joined_by=sheet.joined_by,
                )
                for sheet, name in sheets
            ],
        ),
        _rid(request),
    )
