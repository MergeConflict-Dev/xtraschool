"""Users and privileges (PT-001).

`GET/POST /users`, `PATCH /users/{id}`, `POST /users/{id}/disable|enable`,
`DELETE /users/{id}` (soft), `GET/PUT /users/{id}/grants` — DEVELOPMENT.md
section 3.4.

Every endpoint is behind a `USERS_READ` or `USERS_WRITE` permission, which
only Admin holds (SH-014). An Organiser runs a contest; accounts and who may
reach them are the platform's.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, status
from pydantic import BaseModel, ConfigDict, EmailStr, Field

from extraschool_api.api.deps import Principal, TaskQueueDep, require
from extraschool_api.api.envelope import Envelope, Page, envelope
from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.api.pagination import (
    DEFAULT_PAGE_SIZE,
    MAX_LIMIT,
    OffsetParams,
    PageParamsDep,
)
from extraschool_api.db import SessionDep, SettingsDep
from extraschool_api.models.examiner import ExaminerDevice  # noqa: F401 - DeviceDetail reads it
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Permission, Role
from extraschool_api.services import users as service

router = APIRouter(prefix="/users", tags=["users"])

MAX_NAME = 200

ReadDep = Annotated[Principal, Depends(require(Permission.USERS_READ))]
WriteDep = Annotated[Principal, Depends(require(Permission.USERS_WRITE))]


class GrantOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    role: Role
    #: Null means every evaluation, present and future.
    evaluation_id: uuid.UUID | None = None


class UserDetail(BaseModel):
    """A user as the admin screen sees them: status, dates and grants.

    Deliberately NOT named `UserOut`. `auth.UserOut` already exists for the
    signed-in user, and two schemas with one name make FastAPI qualify both
    with their module path -- the generated client ends up exporting
    `extraschool_api__routers__users__UserOut`, and the name every consumer
    imports disappears. Found by regenerating the client, which is what the
    drift check is for.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    name: str
    is_active: bool
    must_change_password: bool
    last_login_at: datetime | None = None
    created_at: datetime
    grants: list[GrantOut] = Field(default_factory=list)

    @classmethod
    def of(cls, user: User, grants: list[RoleGrant]) -> UserDetail:
        return cls(
            id=user.id,
            email=user.email,
            name=user.name,
            is_active=user.is_active,
            must_change_password=user.must_change_password,
            last_login_at=user.last_login_at,
            created_at=user.created_at,
            grants=[GrantOut.model_validate(grant) for grant in grants],
        )


class GrantIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Role
    evaluation_id: uuid.UUID | None = None


class UserIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    name: str = Field(min_length=1, max_length=MAX_NAME)
    #: May be empty: an account with no grant can sign in and reach nothing,
    #: which is a reasonable thing to create deliberately before deciding
    #: what someone will do.
    grants: list[GrantIn] = Field(default_factory=list)


class UserPatch(BaseModel):
    """Only what is present is changed.

    `extra="forbid"` so a misspelled field is a 422 rather than a silent
    no-op save — the same reason WordPatch forbids them.
    """

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    email: EmailStr | None = None


class GrantsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grants: list[GrantIn] = Field(default_factory=list)


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


def _to_service(grants: list[GrantIn]) -> list[service.GrantIn]:
    return [service.GrantIn(role=g.role, evaluation_id=g.evaluation_id) for g in grants]


@router.get("", summary="List users", response_model=Page[UserDetail])
async def list_users(
    request: Request,
    session: SessionDep,
    _principal: ReadDep,
    params: PageParamsDep,
    q: Annotated[
        str | None, Query(max_length=100, description="Part of a name or an address.")
    ] = None,
    role: Annotated[Role | None, Query(description="Only users holding this role.")] = None,
    is_active: Annotated[
        bool | None, Query(description="Disabled accounts are included by default.")
    ] = None,
    page: Annotated[
        int | None,
        Query(
            ge=1,
            description=(
                "Numbered pages instead of a cursor, for the portal's users "
                "table. Section 3.2 allows this for admin tables; past the "
                "row ceiling in api/pagination.py it is a 422. "
                "Ignores ?cursor=."
            ),
        ),
    ] = None,
    page_size: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_PAGE_SIZE,
) -> Page[UserDetail]:
    """Cursor-paged by default; numbered when `page` is given.

    Numbered for PT-002, which is the admin table 3.2 makes the exception
    for: an administrator hunting for one person jumps to a page rather than
    walking to it. `page` wins over `cursor` rather than erroring, as it does
    for words -- the two cannot both be honoured and a client that sent both
    has already decided.
    """
    if page is not None:
        numbered, grants = await service.list_users_by_page(
            session,
            params=OffsetParams(page=page, page_size=page_size, sort=params.sort),
            q=q,
            role=role,
            is_active=is_active,
        )
        rows = [UserDetail.of(user, grants.get(user.id, [])) for user in numbered.rows]
        meta = numbered.meta.model_copy(update={"request_id": _rid(request)})
        return Page[UserDetail](data=rows, meta=meta)

    result, grants = await service.list_users(
        session, params=params, q=q, role=role, is_active=is_active
    )
    rows = [UserDetail.of(user, grants.get(user.id, [])) for user in result.rows]
    meta = result.meta.model_copy(update={"request_id": _rid(request)})
    return Page[UserDetail](data=rows, meta=meta)


@router.post(
    "",
    summary="Create a user",
    response_model=Envelope[UserDetail],
    status_code=status.HTTP_201_CREATED,
)
async def create_user(
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    queue: TaskQueueDep,
    _principal: WriteDep,
    body: UserIn,
) -> Envelope[UserDetail]:
    """Creates the account and emails an invitation to choose a password.

    No password is set or returned. One an administrator invents is one two
    people know, and it never gets rotated.
    """
    user, grants = await service.create_user(
        session,
        settings,
        queue,
        email=str(body.email),
        name=body.name,
        grants=_to_service(body.grants),
    )
    return envelope(UserDetail.of(user, grants), _rid(request))


@router.get("/{user_id}", summary="One user", response_model=Envelope[UserDetail])
async def get_user(
    request: Request, session: SessionDep, _principal: ReadDep, user_id: uuid.UUID
) -> Envelope[UserDetail]:
    user, grants = await service.get_user(session, user_id)
    return envelope(UserDetail.of(user, grants), _rid(request))


@router.patch("/{user_id}", summary="Edit a user", response_model=Envelope[UserDetail])
async def update_user(
    request: Request,
    session: SessionDep,
    _principal: WriteDep,
    user_id: uuid.UUID,
    body: UserPatch,
) -> Envelope[UserDetail]:
    user, grants = await service.update_user(
        session, user_id, name=body.name, email=str(body.email) if body.email else None
    )
    return envelope(UserDetail.of(user, grants), _rid(request))


@router.post("/{user_id}/disable", summary="Disable a user", response_model=Envelope[UserDetail])
async def disable_user(
    request: Request, session: SessionDep, principal: WriteDep, user_id: uuid.UUID
) -> Envelope[UserDetail]:
    """Ends their sessions as well as refusing the next sign-in.

    `resolve_session` checks `is_active` on every request and revokes the
    session when it is false, so this takes effect immediately rather than
    whenever the cookie happens to expire.
    """
    _refuse_self(principal, user_id, "disable")
    user = await service.set_active(session, user_id, False)
    _, grants = await service.get_user(session, user_id)
    return envelope(UserDetail.of(user, grants), _rid(request))


@router.post("/{user_id}/enable", summary="Enable a user", response_model=Envelope[UserDetail])
async def enable_user(
    request: Request, session: SessionDep, _principal: WriteDep, user_id: uuid.UUID
) -> Envelope[UserDetail]:
    user = await service.set_active(session, user_id, True)
    _, grants = await service.get_user(session, user_id)
    return envelope(UserDetail.of(user, grants), _rid(request))


@router.delete("/{user_id}", summary="Remove a user", response_model=Envelope[UserDetail])
async def delete_user(
    request: Request, session: SessionDep, principal: WriteDep, user_id: uuid.UUID
) -> Envelope[UserDetail]:
    """Soft. The row stays so audit lines can still name the person."""
    _refuse_self(principal, user_id, "remove")
    user = await service.delete_user(session, user_id)
    return envelope(UserDetail.of(user, []), _rid(request))


@router.get("/{user_id}/grants", summary="A user's grants", response_model=Envelope[UserDetail])
async def get_grants(
    request: Request, session: SessionDep, _principal: ReadDep, user_id: uuid.UUID
) -> Envelope[UserDetail]:
    user, grants = await service.get_user(session, user_id)
    return envelope(UserDetail.of(user, grants), _rid(request))


@router.put(
    "/{user_id}/grants", summary="Replace a user's grants", response_model=Envelope[UserDetail]
)
async def put_grants(
    request: Request,
    session: SessionDep,
    principal: WriteDep,
    user_id: uuid.UUID,
    body: GrantsIn,
) -> Envelope[UserDetail]:
    """The whole set, not a diff.

    A PUT that took a partial list would make "remove this role" and "leave
    the others alone" the same request, which is how a privilege survives
    being taken away.
    """
    _refuse_self(principal, user_id, "change your own roles for")
    user, grants = await service.replace_grants(session, user_id, _to_service(body.grants))
    return envelope(UserDetail.of(user, grants), _rid(request))


def _refuse_self(principal: Principal, user_id: uuid.UUID, action: str) -> None:
    """An administrator may not disable, remove or demote themselves.

    The service already refuses the *last* administrator, which is the
    lock-out case. This is the smaller one: an admin who demotes themselves
    by accident while several others exist is not locked out of the
    platform, but is locked out of this screen, and cannot undo it.
    """
    if principal.user.id == user_id:
        raise ProblemError(
            status.HTTP_409_CONFLICT,
            ErrorCode.CONFLICT,
            f"You cannot {action} your own account. Ask another administrator.",
        )


# --- examiner devices (PT-041) ----------------------------------------------
#
# Here rather than in a router of their own: a device belongs to a user, an
# organiser reaches them from that user's row, and a second router would mean
# a second place to remember to guard.


class DeviceDetail(BaseModel):
    """An examiner's laptop, as the admin screen sees it.

    Deliberately NOT named `DeviceOut`, for the same reason UserDetail is not
    `UserOut`: examiner_auth already has a `DeviceOut`, and two schemas with
    one name make FastAPI qualify both with their module path -- the client
    then exports `extraschool_api__routers__users__DeviceOut` and the name a
    consumer would import does not exist. It had already happened here;
    test_conventions now fails on any qualified name rather than waiting for
    somebody to notice a fourth time.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    platform: str
    last_seen_at: datetime
    revoked_at: datetime | None = None


ManageExaminersDep = Annotated[Principal, Depends(require(Permission.EXAMINERS_MANAGE))]


@router.get(
    "/{user_id}/devices",
    summary="An examiner's devices",
    response_model=Envelope[list[DeviceDetail]],
)
async def list_devices(
    request: Request, session: SessionDep, _principal: ManageExaminersDep, user_id: uuid.UUID
) -> Envelope[list[DeviceDetail]]:
    """Name, operating system and when it was last used.

    Revoked devices are included. An organiser working out which laptop went
    missing needs to see the one they revoked last week as well as the live
    ones, and a list that hid it would look like the revoke had deleted it.
    """
    await service.get_user(session, user_id)  # 404s for an unknown or removed user
    devices = await service.list_devices(session, user_id)
    return envelope([DeviceDetail.model_validate(d) for d in devices], _rid(request))


@router.post(
    "/{user_id}/devices/{device_id}/revoke",
    summary="Revoke a device",
    response_model=Envelope[DeviceDetail],
)
async def revoke_device(
    request: Request,
    session: SessionDep,
    _principal: ManageExaminersDep,
    user_id: uuid.UUID,
    device_id: uuid.UUID,
) -> Envelope[DeviceDetail]:
    """Signs that laptop out, now.

    The tokens are rows rather than signed blobs (security/tokens.py), so
    this takes effect on the device's next request instead of whenever an
    access token would have expired. That difference is the whole reason
    this feature can be promised to somebody whose laptop has been stolen.

    The examiner can sign in again on the same machine with a fresh emailed
    code: they have proved they hold the mailbox, and the organiser revoked
    a session rather than the person.
    """
    device = await service.revoke_device(session, user_id, device_id)
    return envelope(DeviceDetail.model_validate(device), _rid(request))
