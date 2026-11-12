"""Examiner sign-in (PT-041).

`/auth/examiner/*`, deliberately separate from `/auth/*` so the two sign-in
modes cannot be confused. The portal's is a cookie and a CSRF token, which
is right for a browser; this is a desktop app that has to resume after a
week in a bag without anybody typing anything, which is what refresh-token
rotation is for.

Every shape here comes from `apps/examiner/src/main/api/contract.ts`, which
was written first because the client had to be built against something.
Renaming a field breaks an app already installed on a laptop.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Request, status
from pydantic import BaseModel, ConfigDict, EmailStr, Field

from extraschool_api.api.deps import TaskQueueDep
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.db import SessionDep, SettingsDep
from extraschool_api.models.examiner import ExaminerDevice, ExaminerSession
from extraschool_api.models.user import User
from extraschool_api.services import examiner_auth as service

router = APIRouter(prefix="/auth/examiner", tags=["spellbee"])


class RequestCodeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr


class RequestCodeOut(BaseModel):
    """The policy, not a report of what happened.

    An address with no account gets the same numbers as one that was just
    sent a code. Anything else — a different body, a different status, a
    measurably different latency — makes this a way of asking whether a
    particular teacher has an account here.
    """

    expires_in: int
    resend_in: int


class DeviceIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: The client's own id, stable across reinstalls on that machine.
    id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=200)
    platform: str = Field(min_length=1, max_length=100)


class VerifyCodeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    code: str = Field(min_length=1, max_length=16)
    device: DeviceIn


class ExaminerOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    email: str


class SessionOut(BaseModel):
    examiner: ExaminerOut
    access_token: str
    refresh_token: str
    #: Seconds, not an absolute time: a laptop shut in a bag for a week
    #: often disagrees with the server about what time it is.
    expires_in: int


class RefreshIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    refresh_token: str = Field(min_length=1, max_length=512)


class RefreshOut(BaseModel):
    access_token: str
    refresh_token: str
    expires_in: int


class SignOutIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: True revokes every device, not only this one.
    everywhere: bool = False


class Acknowledged(BaseModel):
    ok: bool = True


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


async def _bearer(
    db: SessionDep,
    authorization: Annotated[str | None, Header()] = None,
) -> tuple[User, ExaminerSession]:
    """The access token on an authenticated examiner request."""
    if not authorization or not authorization.lower().startswith("bearer "):
        raise ProblemError(
            status.HTTP_401_UNAUTHORIZED,
            ErrorCode.UNAUTHENTICATED,
            "Sign in on this computer to continue.",
        )
    return await service.resolve_access_token(db, authorization[7:].strip())


BearerDep = Annotated[tuple[User, ExaminerSession], Depends(_bearer)]


@router.post(
    "/otp/request",
    summary="Email a sign-in code",
    response_model=Envelope[RequestCodeOut],
    status_code=status.HTTP_202_ACCEPTED,
)
async def request_code(
    request: Request,
    session: SessionDep,
    settings: SettingsDep,
    queue: TaskQueueDep,
    body: RequestCodeIn,
) -> Envelope[RequestCodeOut]:
    """202 for every outcome. See RequestCodeOut."""
    expires_in, resend_in = await service.request_code(
        session, settings, queue, email=str(body.email)
    )
    return envelope(RequestCodeOut(expires_in=expires_in, resend_in=resend_in), _rid(request))


@router.post(
    "/otp/verify", summary="Exchange a code for tokens", response_model=Envelope[SessionOut]
)
async def verify_code(
    request: Request, session: SessionDep, settings: SettingsDep, body: VerifyCodeIn
) -> Envelope[SessionOut]:
    issued = await service.verify_code(
        session,
        settings,
        email=str(body.email),
        code=body.code,
        device=service.DeviceIn(
            id=body.device.id, name=body.device.name, platform=body.device.platform
        ),
    )
    return envelope(
        SessionOut(
            examiner=ExaminerOut.model_validate(issued.user),
            access_token=issued.access_token,
            refresh_token=issued.refresh_token,
            expires_in=issued.expires_in,
        ),
        _rid(request),
    )


@router.post("/refresh", summary="Rotate the tokens", response_model=Envelope[RefreshOut])
async def refresh(
    request: Request, session: SessionDep, settings: SettingsDep, body: RefreshIn
) -> Envelope[RefreshOut]:
    """Every refresh kills the token presented.

    Presenting a dead one means two copies are in play, so the whole family
    is revoked and the answer is 401 `invalid_token` — which the client
    treats as a hard sign-out.
    """
    issued = await service.refresh(session, settings, refresh_token=body.refresh_token)
    return envelope(
        RefreshOut(
            access_token=issued.access_token,
            refresh_token=issued.refresh_token,
            expires_in=issued.expires_in,
        ),
        _rid(request),
    )


class DeviceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    platform: str


class MeOut(BaseModel):
    """The examiner and the device this token belongs to.

    The device is here because the desktop app shows "signed in on
    DESKTOP-HALL" and because an examiner who has been signed out remotely
    should be able to see which machine the organiser revoked. Found by
    running contract.test.ts against this API: the client reads
    `me.device.name`, and an answer without it is a crash on their laptop
    rather than a failing test here.
    """

    examiner: ExaminerOut
    device: DeviceOut


@router.get("/me", summary="The signed-in examiner", response_model=Envelope[MeOut])
async def current_examiner(
    request: Request, session: SessionDep, bearer: BearerDep
) -> Envelope[MeOut]:
    """Not `me`: that name belongs to the portal's /auth/me.

    Handler names are operation ids (SH-018), so two called `me` would
    collapse into one method in the generated client and silently lose the
    other. `dump_openapi.py` refuses the collision rather than letting it
    through."""
    user, examiner_session = bearer
    device = await session.get(ExaminerDevice, examiner_session.device_id)
    if device is None:  # pragma: no cover - the FK makes this unreachable
        raise ProblemError(
            status.HTTP_401_UNAUTHORIZED,
            ErrorCode.INVALID_TOKEN,
            "Sign in again on this computer.",
        )
    return envelope(
        MeOut(
            examiner=ExaminerOut.model_validate(user),
            device=DeviceOut.model_validate(device),
        ),
        _rid(request),
    )


@router.post("/signout", summary="Sign out", response_model=Envelope[Acknowledged])
async def sign_out(
    request: Request, session: SessionDep, bearer: BearerDep, body: SignOutIn
) -> Envelope[Acknowledged]:
    _, examiner_session = bearer
    await service.sign_out(session, examiner_session, everywhere=body.everywhere)
    return envelope(Acknowledged(), _rid(request))
