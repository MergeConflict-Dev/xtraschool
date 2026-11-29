"""Who is making this request, and are they allowed to make it.

Cookies rather than a bearer token, because the portal is a browser app and a
token in JavaScript's reach is a token XSS can read. HttpOnly takes that off
the table; the cost is CSRF, which is what the second cookie here is for.

Same-origin is what makes this workable at all. Firebase Hosting rewrites
/api to Cloud Run (ADR 0008), so the portal and the API share an origin and
the session cookie is first-party. Served from two origins it would be a
third-party cookie, which Safari already blocks outright and Chrome restricts
-- sign-in would simply stop working for some people and not others.

SH-014 builds require_role(scope) on top of CurrentUser. This file deals only
with authentication: who, not what they may do.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated

import structlog
from fastapi import Depends, Request, Response, status

from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.db import SessionDep, SettingsDep
from extraschool_api.models.auth import Session
from extraschool_api.models.user import User
from extraschool_api.security.authorize import (
    Principal,
    evaluation_from_request,
    load_roles,
)
from extraschool_api.security.permissions import Permission, allows, permissions_for
from extraschool_api.security.tokens import tokens_equal
from extraschool_api.services import audit
from extraschool_api.services import auth as auth_service
from extraschool_api.services.mail import Mailer, get_mailer
from extraschool_api.services.storage import ObjectStore, build_object_store
from extraschool_api.services.tasks import TaskQueue, build_queue
from extraschool_api.settings import Settings

CSRF_HEADER = "X-CSRF-Token"

# GET, HEAD and OPTIONS do not change state, so they need no CSRF token. TRACE
# is absent on purpose: it is not safe to allow at all.
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

log = structlog.get_logger()


@dataclass(frozen=True)
class Identity:
    user: User
    session: Session


def set_session_cookies(response: Response, settings: Settings, *, token: str, csrf: str) -> None:
    """Two cookies with deliberately different rules.

    The session cookie is HttpOnly: JavaScript must never be able to read it,
    because that is the whole reason for preferring a cookie to a bearer
    token. The CSRF cookie is readable on purpose -- the client has to copy it
    into the X-CSRF-Token header, and a value it cannot read is a value it
    cannot send.

    SameSite=Lax blocks the cross-site POST that CSRF relies on, which makes
    the token belt-and-braces rather than the only defence. Both are kept:
    Lax does not constrain a sibling subdomain, and browsers have changed
    their minds about SameSite defaults before.

    **Deployed, the session cookie is named `__session`,** set through
    SESSION_COOKIE_NAME in infra/terraform/env/runtime.tf. Firebase Hosting
    forwards exactly one cookie to a Cloud Run rewrite and that is its name;
    everything else is stripped from the request before the backend sees it.
    With the default name, sign-in looked like it worked -- Set-Cookie
    travels back to the browser fine -- and then every authenticated read
    answered 401, because the cookie could not travel the other way.

    Only this one needs the name. The CSRF cookie is never read here:
    `_check_csrf` compares the X-CSRF-Token *header* against the token on the
    session row, and Hosting forwards headers untouched. So it keeps its own
    name and is simply not sent to the server, which costs nothing.

    `__Host-` prefixes are therefore **not** available while the portal is
    served this way, however much their guarantee is wanted: the prefix and
    `__session` are two different fixed names for one cookie. They become
    possible only if the API ever moves off the Hosting rewrite onto its own
    domain, which would be a reversal of ADR 0008 rather than a tidy-up.
    """
    secure = settings.cookie_secure
    response.set_cookie(
        settings.session_cookie_name,
        token,
        max_age=settings.session_absolute_seconds,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )
    response.set_cookie(
        settings.csrf_cookie_name,
        csrf,
        max_age=settings.session_absolute_seconds,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
    )


def clear_session_cookies(response: Response, settings: Settings) -> None:
    for name in (settings.session_cookie_name, settings.csrf_cookie_name):
        # The attributes have to match the ones they were set with or the
        # browser treats it as a different cookie and quietly keeps the old.
        response.delete_cookie(
            name, path="/", secure=settings.cookie_secure, samesite="lax", httponly=False
        )


def _check_csrf(request: Request, session: Session) -> None:
    if request.method in SAFE_METHODS:
        return
    sent = request.headers.get(CSRF_HEADER)
    if not sent or not tokens_equal(sent, session.csrf_token):
        log.warning("csrf_check_failed", path=request.url.path, had_header=bool(sent))
        raise ProblemError(
            status.HTTP_403_FORBIDDEN,
            ErrorCode.CSRF_FAILED,
            "This request could not be verified. Reload the page and try again.",
        )


def client_ip(request: Request) -> str:
    """The caller's address, as Cloud Run reports it.

    Cloud Run sets X-Forwarded-For and appends its own hop, so the client is
    the FIRST entry, not the last. Trusting the last gives every request the
    load balancer's address and makes the per-IP rate limit global.

    This is only safe because nothing but the platform can reach the service:
    the header is attacker-controlled on a directly exposed server.
    """
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        return forwarded.split(",")[0].strip()[:45]
    return request.client.host if request.client else "unknown"


async def current_identity(request: Request, db: SessionDep, settings: SettingsDep) -> Identity:
    """Authenticated, CSRF-checked, but possibly owing a password change.

    Used by the endpoints a person must still be able to reach while they owe
    one: /auth/me, /auth/password, /auth/logout.
    """
    token = request.cookies.get(settings.session_cookie_name)
    if not token:
        raise ProblemError(
            status.HTTP_401_UNAUTHORIZED,
            ErrorCode.UNAUTHENTICATED,
            "Sign in to continue.",
        )

    user, session = await auth_service.resolve_session(db, settings, token)
    _check_csrf(request, session)

    # Every log line for the rest of this request carries the user, which is
    # what DEVELOPMENT.md section 3.3 asks for and what makes an audit trail
    # out of logs that would otherwise only have a path in them.
    structlog.contextvars.bind_contextvars(user_id=str(user.id))
    return Identity(user=user, session=session)


async def current_user(identity: Annotated[Identity, Depends(current_identity)]) -> User:
    """The normal dependency. Refuses anyone who owes a password change.

    Enforced here rather than merely reported to the client, because "the
    portal routes them to the change screen" is a promise the API cannot keep
    on behalf of a desktop app, a curl command or a future client.
    """
    if identity.user.must_change_password:
        raise ProblemError(
            status.HTTP_403_FORBIDDEN,
            ErrorCode.PASSWORD_CHANGE_REQUIRED,
            "Choose a new password before continuing.",
        )
    return identity.user


def mailer(settings: SettingsDep) -> Mailer:
    return get_mailer(settings)


def object_store(request: Request) -> ObjectStore:
    """The bucket, signed for by this service.

    Built once per process and kept on app.state, because constructing it
    discovers credentials and opens a client -- not something to do per
    request on a service that scales to zero and back.

    Lazily, though, and that is the important half. Discovering credentials
    fails on a machine that has never run `gcloud auth application-default
    login`, and building this at startup would mean the whole API refused to
    start there. Nothing but an endpoint that signs a URL needs it, so
    nothing but an endpoint that signs a URL pays for it -- which is also why
    the test suite can run with no Google credentials at all.
    """
    store = getattr(request.app.state, "object_store", None)
    if store is None:
        store = build_object_store(request.app.state.settings)
        request.app.state.object_store = store
    return store


def task_queue(settings: SettingsDep, db: SessionDep) -> TaskQueue:
    """The queue this request should enqueue onto.

    Per request rather than per process, because InlineQueue runs the handler
    on the caller's session and therefore has to be given the caller's.
    """
    return build_queue(settings, db)


IdentityDep = Annotated[Identity, Depends(current_identity)]
CurrentUserDep = Annotated[User, Depends(current_user)]
MailerDep = Annotated[Mailer, Depends(mailer)]
ObjectStoreDep = Annotated[ObjectStore, Depends(object_store)]
TaskQueueDep = Annotated[TaskQueue, Depends(task_queue)]


def require(permission: Permission) -> Callable[..., Awaitable[Principal]]:
    """A dependency that refuses anyone without `permission` (SH-014).

        words: Annotated[Principal, Depends(require(Permission.WORDS_WRITE))]

    The handler receives the `Principal`, so a finer decision inside it
    costs no second lookup.

    It asks for a permission rather than a list of role names on purpose.
    Role lists spread through routers are how a new role ends up with silent
    gaps -- some lists get updated and some do not, and the ones that do not
    fail closed in one place and open in another. See security/permissions.py.
    """

    async def dependency(request: Request, user: CurrentUserDep, db: SessionDep) -> Principal:
        evaluation_id = evaluation_from_request(request)
        roles = await load_roles(db, user.id, evaluation_id)
        principal = Principal(
            user=user,
            roles=roles,
            permissions=permissions_for(roles),
            evaluation_id=evaluation_id,
        )

        if not allows(roles, permission):
            # The roles that were actually in force are logged, because "why
            # was I refused" is usually answered by "your grant is on a
            # different evaluation", and the response deliberately does not
            # say that to the caller.
            log.warning(
                "permission_denied",
                permission=permission.value,
                roles=sorted(role.value for role in roles),
                evaluation_id=str(evaluation_id) if evaluation_id else None,
                path=request.url.path,
            )
            raise ProblemError(
                status.HTTP_403_FORBIDDEN,
                ErrorCode.FORBIDDEN,
                "Your account does not have access to this.",
            )

        structlog.contextvars.bind_contextvars(roles=sorted(role.value for role in roles))
        # Whatever this request changes is written to the audit log as this
        # person's doing (SH-015); services say what, not who.
        audit.bind(
            db,
            user_id=user.id,
            name=user.name,
            request_id=getattr(request.state, "request_id", None),
        )
        return principal

    return dependency
