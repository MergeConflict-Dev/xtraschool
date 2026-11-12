"""Sign in, sign out, and the two ways a password changes.

Which endpoints take a CSRF token and which do not is the thing worth reading
twice. `/login`, `/reset/request` and `/reset/confirm` do not, because there
is no session yet and therefore no token to check -- the dependency that
checks CSRF is the same one that requires a session. Everything else does.

That leaves login CSRF: an attacker can forge a request that signs a victim
into the *attacker's* account, and then watches what they do in it. SameSite
=Lax is the defence -- a cross-site POST carries no cookies, so the forged
response's Set-Cookie is all there is, and it lands on the attacker's own
origin. Worth knowing it is a real attack and that one line of cookie policy
is what stops it.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from fastapi import APIRouter, Request, Response, status
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.deps import (
    IdentityDep,
    TaskQueueDep,
    clear_session_cookies,
    client_ip,
    set_session_cookies,
)
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.db import SessionDep, SettingsDep
from extraschool_api.models.user import User
from extraschool_api.security.authorize import load_roles
from extraschool_api.security.permissions import Role
from extraschool_api.services import auth as auth_service

router = APIRouter(prefix="/auth", tags=["auth"])

# Long enough for a real passphrase, bounded so nobody can make the server
# run Argon2 over a megabyte. Argon2 has no 72-byte truncation bug to work
# around -- that is bcrypt -- so the ceiling is purely about cost.
MAX_PASSWORD_LENGTH = 256


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: str
    name: str
    must_change_password: bool
    last_login_at: datetime | None = None
    #: The roles held everywhere, not on any one evaluation (SH-014).
    #:
    #: Here so the portal can decide what to render and which routes to
    #: guard, which it could not do while the only answer was "signed in".
    #: It is not the authority -- every endpoint re-checks on every request,
    #: because a privilege baked into a sign-in response outlives the grant
    #: being revoked.
    #:
    #: Per-evaluation grants are deliberately absent: there are none until
    #: PT-003 builds evaluations, and a list that mixed the two would invite
    #: a client into thinking a scoped grant works everywhere.
    roles: list[Role] = Field(default_factory=list)


async def _user_out(db: AsyncSession, user: User) -> UserOut:
    """A user, with the global roles that apply to them."""
    roles = await load_roles(db, user.id, None)
    return UserOut(
        id=user.id,
        email=user.email,
        name=user.name,
        must_change_password=user.must_change_password,
        last_login_at=user.last_login_at,
        roles=sorted(roles),
    )


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)


class SignedIn(BaseModel):
    user: UserOut
    #: Also returned in a readable cookie. In the body as well so a client
    #: that cannot read cookies -- a test, a script, the Electron renderer --
    #: has one place to get it from.
    csrf_token: str


class PasswordChangeIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)
    new_password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)


class ResetRequestIn(BaseModel):
    email: EmailStr


class ResetConfirmIn(BaseModel):
    token: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)


class Acknowledged(BaseModel):
    """A body for endpoints that have nothing to say.

    204 would be the usual answer, but it forbids a body and the envelope is
    the API's one response shape. One empty-ish object everywhere beats two
    shapes a client has to branch on.
    """

    ok: bool = True


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


@router.post("/login", summary="Sign in", response_model=Envelope[SignedIn])
async def login(
    payload: LoginIn,
    request: Request,
    response: Response,
    db: SessionDep,
    settings: SettingsDep,
) -> Envelope[SignedIn]:
    result = await auth_service.login(
        db,
        settings,
        email=payload.email,
        password=payload.password,
        ip=client_ip(request),
        user_agent=request.headers.get("User-Agent"),
    )
    set_session_cookies(response, settings, token=result.token, csrf=result.csrf_token)
    return envelope(
        SignedIn(user=await _user_out(db, result.user), csrf_token=result.csrf_token),
        _rid(request),
    )


@router.post("/logout", summary="Sign out", response_model=Envelope[Acknowledged])
async def logout(
    identity: IdentityDep,
    request: Request,
    response: Response,
    db: SessionDep,
    settings: SettingsDep,
) -> Envelope[Acknowledged]:
    await auth_service.logout(db, identity.session)
    clear_session_cookies(response, settings)
    return envelope(Acknowledged(), _rid(request))


@router.get("/me", summary="The signed-in user", response_model=Envelope[UserOut])
async def me(identity: IdentityDep, request: Request, db: SessionDep) -> Envelope[UserOut]:
    """Deliberately IdentityDep, not CurrentUserDep.

    Someone who owes a password change still needs to be told who they are
    and that they owe one -- refusing this endpoint would leave the portal
    with a 403 and nothing to render.
    """
    return envelope(await _user_out(db, identity.user), _rid(request))


@router.post("/password", summary="Change your password", response_model=Envelope[SignedIn])
async def change_password(
    payload: PasswordChangeIn,
    identity: IdentityDep,
    request: Request,
    response: Response,
    db: SessionDep,
    settings: SettingsDep,
) -> Envelope[SignedIn]:
    """Also the first-login change, which is why it is IdentityDep.

    The response carries fresh cookies: every session is revoked, including
    this one, and a new one issued. A client that ignores Set-Cookie will
    find itself signed out, which is the correct outcome for a client that
    ignores Set-Cookie.
    """
    result = await auth_service.change_password(
        db,
        settings,
        user=identity.user,
        current_password=payload.current_password,
        new_password=payload.new_password,
        ip=client_ip(request),
        user_agent=request.headers.get("User-Agent"),
    )
    set_session_cookies(response, settings, token=result.token, csrf=result.csrf_token)
    return envelope(
        SignedIn(user=await _user_out(db, result.user), csrf_token=result.csrf_token),
        _rid(request),
    )


@router.post(
    "/reset/request",
    summary="Ask for a password-reset link",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=Envelope[Acknowledged],
)
async def request_reset(
    payload: ResetRequestIn,
    request: Request,
    db: SessionDep,
    settings: SettingsDep,
    queue: TaskQueueDep,
) -> Envelope[Acknowledged]:
    """202 whatever happens.

    Unknown address, disabled account, throttled, sent: one answer. Any
    difference -- status, wording, even a measurably different latency -- turns
    this into a way to ask whether a given person has an account here. They
    are children's teachers and organisers; that is not a question to answer.
    """
    await auth_service.request_password_reset(db, settings, queue, email=payload.email)
    return envelope(Acknowledged(), _rid(request))


@router.post(
    "/reset/confirm",
    summary="Set a new password from a reset link",
    response_model=Envelope[Acknowledged],
)
async def confirm_reset(
    payload: ResetConfirmIn,
    request: Request,
    response: Response,
    db: SessionDep,
    settings: SettingsDep,
) -> Envelope[Acknowledged]:
    """No session is issued here, on purpose.

    Whoever followed the link proved they can read the mailbox, which is not
    the same as proving they are the account holder. They sign in afterwards,
    with the password they just chose.
    """
    await auth_service.confirm_password_reset(
        db, settings, token=payload.token, new_password=payload.new_password
    )
    # Any session this browser was holding has just been revoked; clearing the
    # cookies stops the client sending a dead one on every subsequent request.
    clear_session_cookies(response, settings)
    return envelope(Acknowledged(), _rid(request))


__all__ = ["router"]
