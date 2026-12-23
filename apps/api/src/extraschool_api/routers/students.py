"""The student master (PT-006).

Nested under `/evaluations/{evaluation_id}` so a grant made on one contest
authorises this contest and no other (security/authorize.py reads the path
parameter).
"""

from __future__ import annotations

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Query, Request, UploadFile
from pydantic import BaseModel, ConfigDict, Field

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.api.uploads import read_upload
from extraschool_api.db import SessionDep
from extraschool_api.security.permissions import Permission
from extraschool_api.services import student_sheets as sheets
from extraschool_api.services import students as service

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])


class MasterRowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    #: The line number Excel shows, header included.
    row: int
    reg_no: str
    name: str
    action: Literal["added", "updated", "unchanged", "rejected"]
    reason: str | None = None
    warning: str | None = None


class MasterSampleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    row: int
    reg_no: str
    name: str
    class_label: str
    school: str
    state: str
    coordinator: str | None
    action: Literal["added", "updated", "unchanged", "rejected"]


class MasterReportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    dry_run: bool
    #: The sheet that was read, and every sheet in the file, so the preview
    #: can offer the others.
    sheet: str
    sheets: list[str]
    added: int
    updated: int
    unchanged: int
    rejected: int
    warnings: int
    not_in_file: int
    folders_added: int
    #: Sheets that were waiting as "unknown student" and now match.
    rematched: int
    #: Rejected rows and rows with a warning, at most 500.
    rows: list[MasterRowOut]
    rows_truncated: bool
    #: The first students that will be kept, as they will be stored.
    sample: list[MasterSampleOut] = []


@router.post("/master", summary="Upload the student master")
async def upload_master(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.STUDENTS_WRITE))],
    file: Annotated[UploadFile, File(description="An .xlsx or .csv file.")],
    sheet: Annotated[
        str | None,
        Query(
            max_length=100,
            description="Which sheet to read. Defaults to the one named for the module.",
        ),
    ] = None,
    dry_run: Annotated[
        bool, Query(description="Validate and report without writing anything.")
    ] = False,
) -> Envelope[MasterReportOut]:
    """Apply the client's master sheet, or preview what applying it would do.

    Students are matched on REG NO. New ones are added and changed ones
    updated; a student left out of the file is kept, and counted in
    `not_in_file`. State, school, class and section folders are created as
    the rows need them.
    """
    data = await read_upload(file)
    try:
        report = await service.import_master(
            session, evaluation_id, data, sheet=sheet, dry_run=dry_run
        )
    except sheets.SheetError as exc:
        raise ProblemError(422, ErrorCode.UNPROCESSABLE, str(exc)) from exc
    return envelope(
        MasterReportOut.model_validate(report), getattr(request.state, "request_id", None)
    )


class RemoveStudentsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: Repeats are counted once.
    ids: list[uuid.UUID] = Field(min_length=1, max_length=service.MAX_REMOVE)


class StudentsRemovedOut(BaseModel):
    removed: int


@router.post(
    "/students/remove",
    summary="Remove students from the master",
    response_model=Envelope[StudentsRemovedOut],
)
async def remove_students(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.STUDENTS_REMOVE))],
    body: RemoveStudentsIn,
) -> Envelope[StudentsRemovedOut]:
    """Take students out of this contest: all of the ids, or none of them.

    409 if any of them has sheets already, saying how many -- remove those
    submissions first. 404 if any id is not a student of this contest. 409
    as well if the contest is finalised or archived, as for the master.
    A POST rather than a DELETE because it carries a body, which a DELETE
    may not reliably do.
    """
    removed = await service.remove_students(session, evaluation_id, body.ids)
    return envelope(StudentsRemovedOut(removed=removed), getattr(request.state, "request_id", None))
