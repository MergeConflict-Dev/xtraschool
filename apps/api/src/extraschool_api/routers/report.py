"""The Merged report step (PT-031).

GET /evaluations/{id}/report        figures, filter options, the leaderboard page
GET /evaluations/{id}/report.xlsx   the same rows, every page, filters on top
GET /evaluations/{id}/report.pdf    the same again, laid out to print (PT-033)

Both take the same filters, so an export is exactly what is on screen:
`state`, `class` (a class number: -2 LKG ... 12), `school`, `status`, `flag`
(an AI flag, or "any"), `q`, `top_n` with `top_scope` (class, state, school
or overall), and `folder`.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.db import SessionDep
from extraschool_api.security.permissions import Permission
from extraschool_api.services import audit, report_pdf
from extraschool_api.services import report as service
from extraschool_api.services.results import STATUS_WORDS
from extraschool_api.services.rubrics import class_label

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.RESULTS_READ))]
ExportDep = Annotated[Principal, Depends(require(Permission.RESULTS_EXPORT))]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


def filters(
    state: Annotated[str | None, Query(max_length=120)] = None,
    klass: Annotated[int | None, Query(alias="class", ge=-3, le=12)] = None,
    school: Annotated[str | None, Query(max_length=200)] = None,
    coordinator: Annotated[
        str | None,
        Query(max_length=200, description="Empty for students with no coordinator."),
    ] = None,
    status: service.Status | None = None,
    flag: Annotated[str | None, Query(max_length=40)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    top_n: Annotated[int | None, Query(ge=1, le=1000)] = None,
    top_scope: service.Scope = "class",
    folder: Annotated[uuid.UUID | None, Query()] = None,
) -> service.Filters:
    return service.Filters(
        state=state or None,
        class_key=klass,
        school=school or None,
        coordinator=coordinator,
        status=status,
        flag=flag or None,
        q=q or None,
        top_n=top_n,
        top_scope=top_scope,
        folder_id=folder,
    )


FiltersDep = Annotated[service.Filters, Depends(filters)]

SCOPE_WORDS = {"class": "class", "state": "state", "school": "school", "overall": "overall"}


def describe(f: service.Filters) -> str:
    """The filters in words, for the top of an exported file."""
    parts = []
    if f.state:
        parts.append(f"State: {f.state}")
    if f.class_key is not None:
        parts.append(f"Class: {class_label(f.class_key)}")
    if f.school:
        parts.append(f"School: {f.school}")
    if f.coordinator is not None:
        parts.append(f"Coordinator: {f.coordinator or 'none'}")
    if f.status:
        parts.append(f"Status: {STATUS_WORDS[f.status]}")
    if f.flag:
        parts.append("Flagged by the AI" if f.flag == "any" else f"AI flag: {f.flag}")
    if f.q:
        parts.append(f"Search: {f.q}")
    if f.top_n:
        per = "overall" if f.top_scope == "overall" else f"per {SCOPE_WORDS[f.top_scope]}"
        parts.append(f"Top {f.top_n} {per}")
    return " · ".join(parts)


class KpisOut(BaseModel):
    students: int
    average_pct: Decimal | None
    spread_pct: Decimal | None
    highest_pct: Decimal | None
    top5_from_pct: Decimal | None
    checked_by_person: int


class ClassOptionOut(BaseModel):
    key: int
    label: str


class OptionsOut(BaseModel):
    states: list[str]
    classes: list[ClassOptionOut]
    schools: list[str]
    flags: list[str]
    #: Empty string for students with no coordinator.
    coordinators: list[str]


class ReportRowOut(BaseModel):
    entry_id: uuid.UUID
    rank: int
    scope_rank: int
    student: str
    reg_no: str
    class_label: str
    school: str
    state: str
    paper: str
    total: Decimal
    out_of: int
    pct: Decimal
    ai_total: Decimal
    change: Decimal
    flags: list[str]
    checked_by: str | None
    status: service.Status


class ReportOut(BaseModel):
    kpis: KpisOut
    options: OptionsOut
    rows: list[ReportRowOut]
    total: int
    page_size: int
    tied_groups: int
    not_marked: int
    #: The filters in words, as an export prints them.
    showing: str
    #: The most students a PDF holds; past it, the screen offers Excel.
    pdf_row_limit: int


@router.get("/report", summary="The merged report", response_model=Envelope[ReportOut])
async def get_report(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _: ReadDep,
    the_filters: FiltersDep,
    sort: service.Sort = "rank",
    direction: Annotated[service.Direction, Query(alias="dir")] = "asc",
    page: Annotated[int, Query(ge=1)] = 1,
) -> Envelope[ReportOut]:
    found = await service.report(
        session, evaluation_id, the_filters, sort=sort, direction=direction, page=page
    )
    return envelope(
        ReportOut(
            kpis=KpisOut(**found.kpis.__dict__),
            options=OptionsOut(
                states=found.options.states,
                classes=[ClassOptionOut(key=k, label=lbl) for k, lbl in found.options.classes],
                schools=found.options.schools,
                flags=found.options.flags,
                coordinators=found.options.coordinators,
            ),
            rows=[ReportRowOut(**row.__dict__) for row in found.rows],
            total=found.total,
            page_size=service.PAGE_SIZE,
            tied_groups=found.tied_groups,
            not_marked=found.not_marked,
            showing=describe(the_filters),
            pdf_row_limit=report_pdf.MAX_ROWS,
        ),
        _rid(request),
    )


@router.get(
    "/report.xlsx",
    summary="The merged report as Excel, as filtered",
    response_class=Response,
    responses={
        200: {"content": {"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {}}}
    },
)
async def report_xlsx(
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _: ExportDep,
    the_filters: FiltersDep,
) -> Response:
    name, data = await service.report_xlsx(
        session, evaluation_id, the_filters, describe=describe(the_filters)
    )
    audit.note(
        session,
        "export.report",
        evaluation_id=evaluation_id,
        target=name,
        filters=describe(the_filters) or None,
    )
    await session.commit()
    return Response(
        data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )


@router.get(
    "/report.pdf",
    summary="The merged report as a PDF, as filtered",
    response_class=Response,
    responses={200: {"content": {"application/pdf": {}}}},
)
async def report_as_pdf(
    evaluation_id: uuid.UUID,
    session: SessionDep,
    principal: ExportDep,
    the_filters: FiltersDep,
) -> Response:
    showing = describe(the_filters)
    name, data = await report_pdf.report_pdf(
        session, evaluation_id, the_filters, describe=showing, by=principal.user.name
    )
    audit.note(
        session,
        "export.report",
        evaluation_id=evaluation_id,
        target=name,
        filters=showing or None,
        format="pdf",
    )
    await session.commit()
    return Response(
        data,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )
