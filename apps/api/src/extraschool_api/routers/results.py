"""The Results step (PT-026).

GET /evaluations/{id}/results        one paper's ranked marks, a page at a time
GET /evaluations/{id}/results.xlsx   every paper, a sheet each
GET /evaluations/{id}/results/{entry}/pdf   one student's result, to print

`?paper=` picks the paper (the first with marks when left out), `?rank_by=`
ranks within each class (the default), each state or the whole paper, and
`?folder=` limits the results -- and so the ranks -- to one folder's subtree.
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
from extraschool_api.routers.report import ClassOptionOut
from extraschool_api.security.permissions import Permission
from extraschool_api.services import audit, result_pdf
from extraschool_api.services import results as service

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.RESULTS_READ))]
ExportDep = Annotated[Principal, Depends(require(Permission.RESULTS_EXPORT))]
FolderQuery = Annotated[uuid.UUID | None, Query(alias="folder")]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class PaperTabOut(BaseModel):
    id: uuid.UUID
    name: str
    classes: list[str]
    marked: int


class ResultColumnOut(BaseModel):
    key: str
    name: str
    max: int


class ResultRowOut(BaseModel):
    entry_id: uuid.UUID
    rank: int
    rank_in: str
    student: str
    reg_no: str
    class_label: str
    school: str
    state: str
    #: Final marks by criterion key.
    marks: dict[str, Decimal]
    total: Decimal
    ai_total: Decimal
    status: service.Status


class ResultsOut(BaseModel):
    papers: list[PaperTabOut]
    #: The paper shown; null when the contest has no papers yet.
    paper: PaperTabOut | None
    version: int | None
    columns: list[ResultColumnOut]
    out_of: int
    rank_by: service.RankBy
    rows: list[ResultRowOut]
    #: Rows on this paper (matching the search), across all pages.
    total: int
    page_size: int
    not_marked: int
    flagged: int
    changed: int
    #: The classes this paper is set for, to filter by.
    classes: list[ClassOptionOut]


@router.get("/results", summary="One paper's ranked results", response_model=Envelope[ResultsOut])
async def get_results(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _: ReadDep,
    paper: uuid.UUID | None = None,
    rank_by: service.RankBy = "class",
    folder: FolderQuery = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    klass: Annotated[
        int | None, Query(alias="class", ge=-3, le=12, description="10 is Class X, -2 is LKG.")
    ] = None,
    coordinator: Annotated[
        str | None,
        Query(max_length=200, description="Empty for students with no coordinator."),
    ] = None,
    sort: Annotated[
        str,
        Query(
            max_length=80,
            description="rank, student, class, total, ai, status, or mark:<criterion key>.",
        ),
    ] = "rank",
    direction: Annotated[service.Direction, Query(alias="dir")] = "asc",
    page: Annotated[int, Query(ge=1)] = 1,
) -> Envelope[ResultsOut]:
    found = await service.results(
        session,
        evaluation_id,
        paper_id=paper,
        rank_by=rank_by,
        folder_id=folder,
        q=q,
        klass=klass,
        coordinator=coordinator,
        sort=sort,
        direction=direction,
        page=page,
    )

    def tab(t: service.PaperTab) -> PaperTabOut:
        return PaperTabOut(id=t.id, name=t.name, classes=t.classes, marked=t.marked)

    return envelope(
        ResultsOut(
            papers=[tab(t) for t in found.papers],
            paper=tab(found.paper) if found.paper else None,
            version=found.version,
            columns=[ResultColumnOut(key=c.key, name=c.name, max=c.max) for c in found.columns],
            out_of=found.out_of,
            rank_by=found.rank_by,
            rows=[ResultRowOut(**row.__dict__) for row in found.rows],
            total=found.total,
            page_size=service.PAGE_SIZE,
            not_marked=found.not_marked,
            flagged=found.flagged,
            changed=found.changed,
            classes=[ClassOptionOut(key=c.key, label=c.name) for c in found.classes],
        ),
        _rid(request),
    )


@router.get(
    "/results.xlsx",
    summary="Every paper's results as Excel",
    response_class=Response,
    responses={
        200: {"content": {"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {}}}
    },
)
async def results_xlsx(
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _: ExportDep,
    rank_by: service.RankBy = "class",
    folder: FolderQuery = None,
) -> Response:
    name, data = await service.results_xlsx(
        session, evaluation_id, rank_by=rank_by, folder_id=folder
    )
    audit.note(session, "export.results", evaluation_id=evaluation_id, target=name)
    await session.commit()
    return Response(
        data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )


@router.get(
    "/results/{entry_id}/pdf",
    summary="One student's result as a PDF",
    response_class=Response,
    responses={200: {"content": {"application/pdf": {}}}},
)
async def result_as_pdf(
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    session: SessionDep,
    principal: ExportDep,
    rank_by: service.RankBy = "class",
) -> Response:
    name, data = await result_pdf.result_pdf(
        session, evaluation_id, entry_id, rank_by=rank_by, by=principal.user.name
    )
    audit.note(session, "export.result", evaluation_id=evaluation_id, target=name, format="pdf")
    await session.commit()
    return Response(
        data,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )
