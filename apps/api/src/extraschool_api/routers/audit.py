"""The contest's audit log (PT-036, SH-015).

GET /evaluations/{id}/audit          lines, newest first, filtered, paged
GET /evaluations/{id}/audit/options  who and what can be filtered by
GET /evaluations/{id}/audit.csv      the same lines as a file

Admin only (AUDIT_READ): the log names every person and what they did, and
the permission matrix gives it to the platform's admins, not a contest's
organisers.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, Page, PageMeta, envelope
from extraschool_api.db import SessionDep
from extraschool_api.security.permissions import Permission
from extraschool_api.services import audit as service

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.AUDIT_READ))]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class AuditLineOut(BaseModel):
    id: int
    at: datetime
    #: Null for the system.
    actor_id: uuid.UUID | None
    actor_name: str
    action: str
    #: The action in words: "Mark changed".
    what: str
    target: str | None
    detail: dict[str, Any]


class ActorOut(BaseModel):
    id: uuid.UUID
    name: str


class ActionOut(BaseModel):
    key: str
    label: str


class AuditOptionsOut(BaseModel):
    actors: list[ActorOut]
    actions: list[ActionOut]


def filters(
    actor: Annotated[uuid.UUID | None, Query(description="One person's lines.")] = None,
    action: Annotated[
        str | None,
        Query(max_length=60, description='An action, or a family of them: "mark".'),
    ] = None,
    since: Annotated[date | None, Query(alias="from", description="From this day.")] = None,
    until: Annotated[date | None, Query(alias="to", description="To this day, inclusive.")] = None,
    q: Annotated[str, Query(max_length=100, description="Who or what it was about.")] = "",
) -> service.AuditFilter:
    return service.AuditFilter(actor_id=actor, action=action, since=since, until=until, q=q)


FiltersDep = Annotated[service.AuditFilter, Depends(filters)]


@router.get("/audit", summary="What was done to this contest", response_model=Page[AuditLineOut])
async def audit_lines(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _principal: ReadDep,
    chosen: FiltersDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=service.MAX_PAGE_SIZE)] = service.DEFAULT_PAGE_SIZE,
) -> Page[AuditLineOut]:
    rows, total = await service.lines(
        session, evaluation_id, chosen, page=page, page_size=page_size
    )
    return Page[AuditLineOut](
        data=[
            AuditLineOut(
                id=line.id,
                at=line.at,
                actor_id=line.actor_id,
                actor_name=line.actor_name,
                action=line.action,
                what=service.describe(line),
                target=line.target,
                detail=line.detail,
            )
            for line in rows
        ],
        meta=PageMeta(
            request_id=_rid(request),
            next_cursor=None,
            has_more=(page - 1) * page_size + len(rows) < total,
            total=total,
        ),
    )


@router.get(
    "/audit/options",
    summary="Who and what the audit log can be filtered by",
    response_model=Envelope[AuditOptionsOut],
)
async def audit_options(
    request: Request, evaluation_id: uuid.UUID, session: SessionDep, _principal: ReadDep
) -> Envelope[AuditOptionsOut]:
    people = await service.actors(session, evaluation_id)
    return envelope(
        AuditOptionsOut(
            actors=[ActorOut(id=actor_id, name=name) for actor_id, name in people],
            actions=[ActionOut(key=key, label=label) for key, label in service.ACTIONS.items()],
        ),
        _rid(request),
    )


@router.get(
    "/audit.csv",
    summary="The audit log as CSV",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}}},
)
async def audit_csv(
    evaluation_id: uuid.UUID, session: SessionDep, _principal: ReadDep, chosen: FiltersDep
) -> Response:
    data = await service.lines_csv(session, evaluation_id, chosen)
    name = f"audit-{evaluation_id}.csv"
    return Response(
        data,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )
