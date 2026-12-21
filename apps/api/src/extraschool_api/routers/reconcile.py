"""Reconcile and the students list (PT-015, PT-007).

GET /evaluations/{id}/reconcile      totals, by school, by coordinator
GET /evaluations/{id}/students       the master, filtered, with sheet status
GET /evaluations/{id}/students.csv   the same, as a file to send someone

A coordinator's mobile number is in these only for someone who may upload
the master (STUDENTS_WRITE): it is what chasing a missing bundle needs, and
nobody who only reads results does.
"""

from __future__ import annotations

import uuid
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, Page, PageMeta, envelope
from extraschool_api.db import SessionDep
from extraschool_api.models.student import Student
from extraschool_api.security.permissions import Permission
from extraschool_api.services import audit
from extraschool_api.services import reconcile as service

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.ENTRIES_READ))]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class SchoolTallyOut(BaseModel):
    state: str
    school: str
    students: int
    received: int
    missing: int


class CoordinatorTallyOut(BaseModel):
    #: Null for students the master gave no coordinator.
    coordinator: str | None
    #: Only for someone who may upload the master.
    coordinator_mobile: str | None
    schools: int
    students: int
    received: int
    missing: int


class ClassTallyOut(BaseModel):
    #: The class number: 10 is Class X, -2 is LKG. What `?class=` takes.
    key: int
    name: str
    students: int
    received: int


class ReconcileOut(BaseModel):
    students: int
    received: int
    missing: int
    #: Students with more than one submission.
    duplicates: int
    #: Loose pages: a label naming nobody in the master, and no label.
    unknown: int
    no_code: int
    by_school: list[SchoolTallyOut]
    by_coordinator: list[CoordinatorTallyOut]
    #: In school order, LKG to Class XII.
    by_class: list[ClassTallyOut]


class StudentRowOut(BaseModel):
    id: uuid.UUID
    reg_no: str
    name: str
    class_label: str
    school: str
    state: str
    coordinator: str | None
    coordinator_mobile: str | None
    #: Submissions received: 0 missing, 1 received, more a duplicate.
    entries: int


def _row(student: Student, entries: int, *, with_mobile: bool) -> StudentRowOut:
    return StudentRowOut(
        id=student.id,
        reg_no=student.reg_no,
        name=student.name,
        class_label=student.class_label,
        school=student.school,
        state=student.state,
        coordinator=student.coordinator,
        coordinator_mobile=student.coordinator_mobile if with_mobile else None,
        entries=entries,
    )


def _filters(
    q: Annotated[str | None, Query(max_length=100)] = None,
    state: Annotated[str | None, Query(max_length=100)] = None,
    school: Annotated[str | None, Query(max_length=300)] = None,
    coordinator: Annotated[
        str | None,
        Query(max_length=200, description="Empty for students with no coordinator."),
    ] = None,
    status: service.Status | None = None,
    klass: Annotated[
        int | None, Query(alias="class", ge=-3, le=12, description="10 is Class X, -2 is LKG.")
    ] = None,
) -> service.StudentFilters:
    return service.StudentFilters(
        q=q, state=state, school=school, coordinator=coordinator, status=status, klass=klass
    )


FiltersDep = Annotated[service.StudentFilters, Depends(_filters)]


@router.get("/reconcile", summary="Who has sent sheets", response_model=Envelope[ReconcileOut])
async def reconcile_summary(
    request: Request, evaluation_id: uuid.UUID, session: SessionDep, principal: ReadDep
) -> Envelope[ReconcileOut]:
    found = await service.summary(session, evaluation_id)
    with_mobile = principal.can(Permission.STUDENTS_WRITE)
    return envelope(
        ReconcileOut(
            students=found.students,
            received=found.received,
            missing=found.missing,
            duplicates=found.duplicates,
            unknown=found.unknown,
            no_code=found.no_code,
            by_school=[
                SchoolTallyOut(
                    state=r.state,
                    school=r.school,
                    students=r.students,
                    received=r.received,
                    missing=r.missing,
                )
                for r in found.by_school
            ],
            by_coordinator=[
                CoordinatorTallyOut(
                    coordinator=r.coordinator,
                    coordinator_mobile=r.coordinator_mobile if with_mobile else None,
                    schools=r.schools,
                    students=r.students,
                    received=r.received,
                    missing=r.missing,
                )
                for r in found.by_coordinator
            ],
            by_class=[
                ClassTallyOut(key=c.key, name=c.name, students=c.students, received=c.received)
                for c in found.by_class
            ],
        ),
        _rid(request),
    )


@router.get("/students", summary="The student master", response_model=Page[StudentRowOut])
async def list_students(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    principal: ReadDep,
    filters: FiltersDep,
    sort: service.StudentSort = "name",
    direction: Annotated[service.Direction, Query(alias="dir")] = "asc",
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=service.MAX_PAGE_SIZE)] = service.DEFAULT_PAGE_SIZE,
) -> Page[StudentRowOut]:
    rows, total = await service.list_students(
        session,
        evaluation_id,
        filters,
        sort=sort,
        direction=direction,
        page=page,
        page_size=page_size,
    )
    with_mobile = principal.can(Permission.STUDENTS_WRITE)
    return Page[StudentRowOut](
        data=[_row(student, n, with_mobile=with_mobile) for student, n in rows],
        meta=PageMeta(
            request_id=_rid(request),
            next_cursor=None,
            has_more=(page - 1) * page_size + len(rows) < total,
            total=total,
        ),
    )


@router.get(
    "/students.csv",
    summary="The student master as CSV",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}}},
)
async def students_csv(
    evaluation_id: uuid.UUID,
    session: SessionDep,
    principal: ReadDep,
    filters: FiltersDep,
) -> Response:
    name, data = await service.students_csv(
        session,
        evaluation_id,
        filters,
        with_mobile=principal.can(Permission.STUDENTS_WRITE),
    )
    audit.note(
        session,
        "export.students",
        evaluation_id=evaluation_id,
        target=name,
        with_mobiles=principal.can(Permission.STUDENTS_WRITE) or None,
    )
    await session.commit()
    return Response(
        data,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )
