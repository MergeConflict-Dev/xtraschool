"""QR labels (PT-010).

Three reads: what a selection would print and what can be selected; the
PDF itself; and the log of what has been printed. The PDF is a plain GET
so the portal can link to it and let the browser's own download handle it,
as the word list export does.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, Page, PageMeta, envelope
from extraschool_api.db import SessionDep
from extraschool_api.security.permissions import Permission
from extraschool_api.services import labels as service

router = APIRouter(prefix="/evaluations/{evaluation_id}/labels", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.EVALUATIONS_READ))]
PrintDep = Annotated[Principal, Depends(require(Permission.STUDENTS_WRITE))]

StateQ = Annotated[str | None, Query(max_length=80)]
SchoolQ = Annotated[str | None, Query(max_length=200)]
CoordinatorQ = Annotated[str | None, Query(max_length=120)]
ClassQ = Annotated[
    int | None, Query(alias="class", ge=-3, le=12, description="10 is Class X, -2 is LKG.")
]
CopiesQ = Annotated[int, Query(ge=1, le=service.MAX_COPIES)]
RegNoQ = Annotated[
    str | None, Query(max_length=40, description="One student's label, to reprint it.")
]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class FacetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    name: str
    students: int
    #: For a school: the state it is in, since two states may each have a
    #: "Kendriya Vidyalaya".
    state: str | None = None


class ClassFacetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    #: The class number `?class=` takes: 10 is Class X, -2 is LKG.
    key: int
    name: str
    students: int


class LabelSummaryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    students: int
    labels: int
    pages: int
    #: The most one PDF may hold.
    max_labels: int
    states: list[FacetOut]
    schools: list[FacetOut]
    coordinators: list[FacetOut]
    classes: list[ClassFacetOut]


class PrintRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    created_at: datetime
    printed_by: str | None
    filters: dict[str, str]
    students: int
    copies: int
    pages: int


class LabelStudentOut(BaseModel):
    id: uuid.UUID
    reg_no: str
    name: str
    class_label: str
    school: str
    state: str
    coordinator: str | None
    #: The label's QR code as an SVG data URI: what the sticker carries.
    qr: str


@router.get(
    "/students",
    summary="The students a selection would print, with their codes",
    response_model=Page[LabelStudentOut],
)
async def label_students(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _principal: ReadDep,
    state: StateQ = None,
    school: SchoolQ = None,
    coordinator: CoordinatorQ = None,
    klass: ClassQ = None,
    q: Annotated[str, Query(max_length=100, description="Name, REG NO or school.")] = "",
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=service.MAX_PAGE_SIZE)] = service.DEFAULT_PAGE_SIZE,
) -> Page[LabelStudentOut]:
    """In print order: state, school, class, section, REG NO."""
    students, total = await service.list_students(
        session,
        evaluation_id,
        service.LabelFilter(state=state, school=school, coordinator=coordinator, klass=klass),
        q=q,
        page=page,
        page_size=page_size,
    )
    return Page[LabelStudentOut](
        data=[
            LabelStudentOut(
                id=student.id,
                reg_no=student.reg_no,
                name=student.name,
                class_label=student.class_label,
                school=student.school,
                state=student.state,
                coordinator=student.coordinator,
                qr=service.qr_svg(student),
            )
            for student in students
        ],
        meta=PageMeta(
            request_id=_rid(request),
            next_cursor=None,
            has_more=(page - 1) * page_size + len(students) < total,
            total=total,
        ),
    )


@router.get("/summary", summary="What a label selection would print")
async def label_summary(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _principal: ReadDep,
    state: StateQ = None,
    school: SchoolQ = None,
    coordinator: CoordinatorQ = None,
    klass: ClassQ = None,
    copies: CopiesQ = 1,
) -> Envelope[LabelSummaryOut]:
    result = await service.summary(
        session,
        evaluation_id,
        service.LabelFilter(state=state, school=school, coordinator=coordinator, klass=klass),
        copies=copies,
    )
    return envelope(
        LabelSummaryOut(
            students=result.students,
            labels=result.labels,
            pages=result.pages,
            max_labels=service.MAX_LABELS,
            states=[FacetOut.model_validate(f) for f in result.states],
            schools=[FacetOut.model_validate(f) for f in result.schools],
            coordinators=[FacetOut.model_validate(f) for f in result.coordinators],
            classes=[ClassFacetOut.model_validate(c) for c in result.classes],
        ),
        _rid(request),
    )


@router.get(
    ".pdf",
    summary="Download QR labels",
    response_class=Response,
    responses={200: {"content": {"application/pdf": {}}}},
)
async def label_pdf(
    evaluation_id: uuid.UUID,
    session: SessionDep,
    principal: PrintDep,
    state: StateQ = None,
    school: SchoolQ = None,
    coordinator: CoordinatorQ = None,
    klass: ClassQ = None,
    copies: CopiesQ = 1,
    reg_no: RegNoQ = None,
    guides: Annotated[
        bool, Query(description="Outline each label, for a test print on plain paper.")
    ] = False,
) -> Response:
    """A4, 24 labels a sheet. Logged as a print run."""
    data, filename = await service.print_labels(
        session,
        evaluation_id,
        service.LabelFilter(
            state=state, school=school, coordinator=coordinator, reg_no=reg_no, klass=klass
        ),
        printed_by=principal.user.id,
        copies=copies,
        guides=guides,
    )
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/runs", summary="Label sheets printed so far")
async def label_runs(
    request: Request, evaluation_id: uuid.UUID, session: SessionDep, _principal: ReadDep
) -> Envelope[list[PrintRunOut]]:
    runs = await service.recent_runs(session, evaluation_id)
    return envelope([PrintRunOut.model_validate(run) for run in runs], _rid(request))
