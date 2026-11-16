"""The organiser's Spell Bee sessions report (PT-043).

    GET /exam-sessions           the list, cursor-paged or numbered
    GET /exam-sessions/export    the same filters, as a spreadsheet
    GET /exam-sessions/{id}      one session and the words it asked

**Separate from routers/examiner_sync.py, which owns the same rows.** That
router is the laptop's: bearer token, field names fixed by a contract
compiled into an app already installed on fifty machines, and
`POST /examiner/sessions` to upload one. This one is the portal's: cookie
session, CSRF, and a permission out of the matrix. Sharing a router would
mean one module with two authentication schemes and a reader having to work
out which applied to the endpoint in front of them.

The path says `exam-sessions` rather than `sessions` because `sessions` is
already the table behind portal sign-in (models/auth.py), and a URL that
reads as "list the login sessions" is one somebody will eventually call by
mistake.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, Page, envelope
from extraschool_api.api.pagination import (
    DEFAULT_PAGE_SIZE,
    MAX_LIMIT,
    OffsetParams,
    PageParamsDep,
)
from extraschool_api.db import SessionDep
from extraschool_api.security.permissions import Permission
from extraschool_api.services import exam_session_sheets as sheets
from extraschool_api.services import exam_sessions as service

router = APIRouter(prefix="/exam-sessions", tags=["spellbee"])

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

ReadDep = Annotated[Principal, Depends(require(Permission.EXAM_RESULTS_READ))]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class ExaminerBriefOut(BaseModel):
    """Just enough of the examiner to render a row.

    Not `UserOut`: that carries roles and `must_change_password`, which are
    account administration and have no business travelling with a report a
    Viewer is allowed to read.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    email: str


class ExamSessionOut(BaseModel):
    """One row of the report."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    examiner: ExaminerBriefOut
    device_id: str
    scope: str
    started_level: int
    started_at: datetime
    ended_at: datetime
    #: Whole seconds. Derived from the two timestamps, not stored.
    duration_seconds: int
    words: int
    level_1: int
    level_2: int
    #: Replays across the whole session, not per word.
    plays: int

    @classmethod
    def of(cls, row: service.SessionRow) -> ExamSessionOut:
        s = row.session
        return cls(
            id=s.id,
            examiner=ExaminerBriefOut.model_validate(s.examiner_user),
            device_id=s.device_id,
            scope=s.scope,
            started_level=s.started_level,
            started_at=s.started_at,
            ended_at=s.ended_at,
            duration_seconds=row.duration_seconds,
            words=row.words,
            level_1=row.level_1,
            level_2=row.level_2,
            plays=row.plays,
        )


class ExamSessionWordOut(BaseModel):
    """A word as it was asked.

    `word` is the text the laptop read out, not a lookup against the list as
    it stands now: an organiser fixing a typo three weeks later must not
    change what the transcript says was asked. `word_id` is nullable for the
    same reason -- the word may since have been withdrawn.
    """

    model_config = ConfigDict(from_attributes=True)

    seq: int
    word: str
    word_id: uuid.UUID | None
    level: int
    plays: int
    asked_at: datetime
    sync_version: int | None


class ExamSessionDetailOut(ExamSessionOut):
    words_asked: list[ExamSessionWordOut]

    @classmethod
    def of_detail(cls, row: service.SessionRow) -> ExamSessionDetailOut:
        return cls(
            **ExamSessionOut.of(row).model_dump(),
            words_asked=[ExamSessionWordOut.model_validate(w) for w in row.session.words],
        )


class Filters(BaseModel):
    """One parameter set, shared by the list and the export.

    Two separate signatures is how an export quietly stops honouring a
    filter somebody added to the table, and the symptom is a spreadsheet
    with more rows in it than the screen that produced it.
    """

    q: str | None = None
    examiner_id: uuid.UUID | None = None
    scope: Literal["national", "state", "both"] | None = None
    started_level: int | None = None
    after: datetime | None = None
    before: datetime | None = None


def filters(
    q: Annotated[
        str | None,
        Query(max_length=100, description="Substring of the examiner's name or email."),
    ] = None,
    examiner_id: Annotated[uuid.UUID | None, Query()] = None,
    scope: Annotated[Literal["national", "state", "both"] | None, Query()] = None,
    started_level: Annotated[int | None, Query(ge=1, le=2)] = None,
    after: Annotated[
        datetime | None, Query(description="Sessions that started at or after this time.")
    ] = None,
    before: Annotated[
        datetime | None, Query(description="Sessions that started strictly before this time.")
    ] = None,
) -> Filters:
    return Filters(
        q=q,
        examiner_id=examiner_id,
        scope=scope,
        started_level=started_level,
        after=after,
        before=before,
    )


FiltersDep = Annotated[Filters, Depends(filters)]


@router.get("", summary="List Spell Bee sessions", response_model=Page[ExamSessionOut])
async def list_sessions(
    request: Request,
    session: SessionDep,
    _principal: ReadDep,
    params: PageParamsDep,
    where: FiltersDep,
    page: Annotated[
        int | None,
        Query(ge=1, description="Numbered pages instead of a cursor. Ignores ?cursor=."),
    ] = None,
    page_size: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_PAGE_SIZE,
) -> Page[ExamSessionOut]:
    """Newest first by default.

    Cursor-paged unless `page` is given, matching the word list: the portal's
    tables carry a numbered pager that a cursor cannot drive, while anything
    walking the whole report wants cursors.
    """
    if page is not None:
        numbered, rows = await service.list_sessions_by_page(
            session,
            params=OffsetParams(page=page, page_size=page_size, sort=params.sort),
            **where.model_dump(),
        )
        meta = numbered.meta.model_copy(update={"request_id": _rid(request)})
        return Page[ExamSessionOut](data=[ExamSessionOut.of(row) for row in rows], meta=meta)

    result, rows = await service.list_sessions(session, params=params, **where.model_dump())
    meta = result.meta.model_copy(update={"request_id": _rid(request)})
    return Page[ExamSessionOut](data=[ExamSessionOut.of(row) for row in rows], meta=meta)


@router.get("/export", summary="Export the sessions report")
async def export_sessions(
    session: SessionDep,
    _principal: ReadDep,
    where: FiltersDep,
    include_words: Annotated[
        bool,
        Query(
            description=(
                "Add a second sheet with every word asked. Many more rows, "
                "so the ceiling is lower when it is on."
            )
        ),
    ] = False,
) -> Response:
    """Exactly the filters the screen is showing, as a spreadsheet.

    Declared before `/{session_id}` deliberately: FastAPI matches routes in
    declaration order, and the other way round "export" is read as a session
    id and fails UUID parsing with a 422 nobody can explain.
    """
    rows = await service.rows_for_export(session, with_words=include_words, **where.model_dump())
    return Response(
        content=sheets.export(rows, with_words=include_words),
        media_type=XLSX_TYPE,
        headers={"Content-Disposition": f'attachment; filename="{sheets.filename()}"'},
    )


@router.get(
    "/{session_id}",
    summary="One session and the words it asked",
    response_model=Envelope[ExamSessionDetailOut],
)
async def get_session(
    request: Request,
    session: SessionDep,
    _principal: ReadDep,
    session_id: uuid.UUID,
) -> Envelope[ExamSessionDetailOut]:
    """The transcript. 404 if the id names nothing.

    The words come back in `seq` order, which is the laptop's own numbering
    and the only ordering that means anything: `asked_at` comes from a
    machine that may have been offline for hours and whose clock nobody
    checked.
    """
    row = await service.get_session(session, session_id)
    return envelope(ExamSessionDetailOut.of_detail(row), _rid(request))
