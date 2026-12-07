"""The audit log (PT-036, SH-015): a contest's, and the platform's.

GET /evaluations/{id}/audit          lines, newest first, filtered, paged
GET /evaluations/{id}/audit/options  who and what can be filtered by
GET /evaluations/{id}/audit.csv      the same lines as a file

GET /audit, /audit/options, /audit.csv
                                     the same three for the platform: users,
                                     roles, examiners' devices, the word bank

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
platform_router = APIRouter(tags=["users"])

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
    return await _page(request, session, evaluation_id, chosen, page, page_size)


async def _page(
    request: Request,
    session: SessionDep,
    evaluation_id: uuid.UUID | None,
    chosen: service.AuditFilter,
    page: int,
    page_size: int,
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
    return await _options(request, session, evaluation_id, service.CONTEST_ACTIONS)


async def _options(
    request: Request,
    session: SessionDep,
    evaluation_id: uuid.UUID | None,
    actions: dict[str, str],
) -> Envelope[AuditOptionsOut]:
    people = await service.actors(session, evaluation_id)
    return envelope(
        AuditOptionsOut(
            actors=[ActorOut(id=actor_id, name=name) for actor_id, name in people],
            actions=[ActionOut(key=key, label=label) for key, label in actions.items()],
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
    return await _csv(session, evaluation_id, chosen, f"audit-{evaluation_id}.csv")


async def _csv(
    session: SessionDep,
    evaluation_id: uuid.UUID | None,
    chosen: service.AuditFilter,
    name: str,
) -> Response:
    data = await service.lines_csv(session, evaluation_id, chosen)
    return Response(
        data,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )


# --- the platform's log -----------------------------------------------------
#
# The same three, over the lines that belong to no contest. Same permission:
# AUDIT_READ is a global admin's, and who made whom an admin is exactly the
# kind of thing the log is for.


@platform_router.get(
    "/audit",
    summary="What was done to users, roles and the word bank",
    response_model=Page[AuditLineOut],
)
async def platform_audit_lines(
    request: Request,
    session: SessionDep,
    _principal: ReadDep,
    chosen: FiltersDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=service.MAX_PAGE_SIZE)] = service.DEFAULT_PAGE_SIZE,
) -> Page[AuditLineOut]:
    return await _page(request, session, None, chosen, page, page_size)


@platform_router.get(
    "/audit/options",
    summary="Who and what the platform's audit log can be filtered by",
    response_model=Envelope[AuditOptionsOut],
)
async def platform_audit_options(
    request: Request, session: SessionDep, _principal: ReadDep
) -> Envelope[AuditOptionsOut]:
    return await _options(request, session, None, service.PLATFORM_ACTIONS)


@platform_router.get(
    "/audit.csv",
    summary="The platform's audit log as CSV",
    response_class=Response,
    responses={200: {"content": {"text/csv": {}}}},
)
async def platform_audit_csv(
    session: SessionDep, _principal: ReadDep, chosen: FiltersDep
) -> Response:
    return await _csv(session, None, chosen, "audit-platform.csv")
