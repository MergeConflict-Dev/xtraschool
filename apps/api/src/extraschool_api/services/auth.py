"""Sign in, sign out, change a password, reset a forgotten one.

Three rules shape most of what follows.

**Nothing here reveals whether an address has an account.** A wrong password
and an unknown address return the same status, the same code and the same
sentence, and they take roughly the same time -- see verify_password, which
hashes against a dummy when there is no user. The reset endpoint answers 202
either way. The leak this avoids is not theoretical: "which of these parents
is registered" is a question worth money to someone.

**The rate limit lives in the database.** There is no Memorystore (ADR 0007)
and no Cloud Armor (ADR 0008), so there is nowhere else for it to live that
survives a Cloud Run instance recycling. A failed attempt is committed before
the 401 is raised, because a rollback would otherwise discard the very row
the limit counts.

**Changing a password revokes sessions; resetting one revokes all of them.**
A person changing their password at the keyboard should not be signed out of
the browser they are using, so their current session survives and every other
one dies. A reset is the compromise case: everything goes.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import structlog
from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.models.auth import Session
from extraschool_api.models.user import User
from extraschool_api.repositories import auth as auth_repo
from extraschool_api.repositories import users as users_repo
from extraschool_api.security.passwords import hash_password, needs_rehash, verify_password
from extraschool_api.security.tokens import hash_token, new_token
from extraschool_api.services import mail_queue
from extraschool_api.services.tasks import TaskQueue
from extraschool_api.settings import Settings

log = structlog.get_logger()

# How stale last_seen_at may get before a request writes it back. Without a
# floor, every authenticated request is also an UPDATE; with one, the idle
# window is accurate to within a minute, which is far finer than twelve hours
# needs.
SESSION_TOUCH_INTERVAL = timedelta(seconds=60)

# Attempts older than the longest window can never affect a decision again.
ATTEMPT_RETENTION = timedelta(hours=1)

# One password-reset email a minute per address, matching the OTP rule in
# DEVELOPMENT.md section 3.8. /auth/reset/request needs no session, so without
# this it is an unauthenticated way to send mail to any address that has an
# account -- repeatedly, until the SMTP daily cap is spent.
RESET_SEND_INTERVAL = timedelta(seconds=60)

_SAME_FOR_EVERYONE = "Email or password is incorrect."


@dataclass(frozen=True)
class LoginResult:
    user: User
    session: Session
    #: The raw cookie value. This is the only moment it exists in plaintext --
    #: the database holds its SHA-256 and cannot produce it again.
    token: str
    csrf_token: str


def _unauthenticated(code: ErrorCode, detail: str) -> ProblemError:
    return ProblemError(status.HTTP_401_UNAUTHORIZED, code, detail)


def _rate_limited(retry_after_seconds: int) -> ProblemError:
    return ProblemError(
        status.HTTP_429_TOO_MANY_REQUESTS,
        ErrorCode.RATE_LIMITED,
        "Too many sign-in attempts. Wait a moment and try again.",
        headers={"Retry-After": str(retry_after_seconds)},
    )


def _validate_new_password(settings: Settings, new: str, *, current: str | None = None) -> None:
    """Length and nothing else, deliberately.

    NIST SP 800-63B withdrew composition rules -- the mixed-case-and-a-digit
    kind -- because they push people towards Passw0rd! and away from length,
    which is the only property that actually helps. A breach-corpus check is
    the rule worth adding later; it needs a corpus, not a regex.
    """
    if len(new.strip()) < settings.min_password_length:
        raise ProblemError(
            422,  # the literal, as in errors.py: Starlette deprecated the name
            ErrorCode.WEAK_PASSWORD,
            f"Choose a password of at least {settings.min_password_length} characters.",
        )
    if current is not None and new == current:
        raise ProblemError(
            422,
            ErrorCode.WEAK_PASSWORD,
            "Choose a password you are not already using.",
        )


async def _enforce_rate_limits(
    db: AsyncSession, settings: Settings, *, email: str, ip: str, now: datetime
) -> None:
    from_ip = await auth_repo.count_attempts_from_ip(db, ip, now - timedelta(minutes=1))
    if from_ip >= settings.login_rate_ip_per_minute:
        log.warning("login_rate_limited", scope="ip", ip=ip, attempts=from_ip)
        raise _rate_limited(60)

    # Failures only. Counting successes too would let someone who signs in ten
    # times in an hour lock themselves out of their own account.
    failures = await auth_repo.count_failures_for_email(db, email, now - ATTEMPT_RETENTION)
    if failures >= settings.login_rate_account_per_hour:
        log.warning("login_rate_limited", scope="account", email=email, attempts=failures)
        raise _rate_limited(3600)


_EXAMINER_AT_THE_PORTAL = (
    "This is an examiner account, for the Spell Bee desktop app. It cannot be "
    "used to sign in to the portal. Ask an administrator if you need portal access."
)


async def _refuse_an_examiner(db: AsyncSession, user: User | None) -> None:
    """Say so, rather than letting them meet a password puzzle they cannot win.

    **This answers "is there an account here", which the rest of this module
    is careful not to.** Both doors are built to reveal nothing: `login`
    checks `is_active` only after the password verifies, and
    `request_password_reset` returns the same 202 to everybody. Naming an
    examiner account gives an unauthenticated caller a way to sort addresses
    into "examiner" and "not", which is a smaller fact than a password but
    not nothing -- it says where an OTP phish would land.

    Accepted deliberately, and kept as narrow as it can be: only an account
    that is examiner and nothing else answers differently. An address with
    no account, a disabled one, and every portal account still get the same
    reply they did before.
    """
    if user is None or not await users_repo.is_examiner_only(db, user.id):
        return
    log.info("portal_refused_an_examiner", user_id=str(user.id))
    raise ProblemError(
        status.HTTP_403_FORBIDDEN,
        ErrorCode.EXAMINER_ACCOUNT,
        _EXAMINER_AT_THE_PORTAL,
    )


async def login(
    db: AsyncSession,
    settings: Settings,
    *,
    email: str,
    password: str,
    ip: str,
    user_agent: str | None,
) -> LoginResult:
    email = users_repo.normalise_email(email)
    now = datetime.now(UTC)

    await _enforce_rate_limits(db, settings, email=email, ip=ip, now=now)

    user = await users_repo.get_by_email(db, email)

    # Before the password, not after, which is where `is_active` is checked.
    # An examiner has no password hash at all, so verification can never
    # succeed and a check after it would be unreachable.
    await _refuse_an_examiner(db, user)

    # Runs even when user is None, against a dummy hash, so the two cases cost
    # the same wall-clock time.
    ok = verify_password(user.password_hash if user else None, password)

    await auth_repo.record_attempt(db, email=email, ip=ip, succeeded=ok)
    if not ok or user is None:
        # Commit first: the attempt is the evidence the rate limit counts, and
        # raising before committing would roll it back.
        await db.commit()
        log.info("login_failed", email=email, ip=ip)
        raise _unauthenticated(ErrorCode.INVALID_CREDENTIALS, _SAME_FOR_EVERYONE)

    # Checked only after the password verified. Checking earlier would answer
    # "does this account exist" to anyone who asked.
    if not user.is_active:
        await db.commit()
        raise ProblemError(
            status.HTTP_403_FORBIDDEN,
            ErrorCode.ACCOUNT_DISABLED,
            "This account has been disabled. Ask an administrator to re-enable it.",
        )

    stored = user.password_hash
    if stored is not None and needs_rehash(stored):
        # The only moment the plaintext is in hand. Skip it and a cost
        # increase applies to new accounts only, which is to say to nobody.
        await users_repo.update_password_hash(db, user, hash_password(password))

    await users_repo.record_login(db, user, now)
    await auth_repo.delete_attempts_before(db, now - ATTEMPT_RETENTION)

    token, csrf = new_token(), new_token()
    session = await auth_repo.create_session(
        db,
        user_id=user.id,
        token_hash=hash_token(token),
        csrf_token=csrf,
        expires_at=now + timedelta(seconds=settings.session_absolute_seconds),
        ip=ip,
        user_agent=user_agent,
    )
    await db.commit()
    log.info("login_succeeded", user_id=str(user.id), session_id=str(session.id))
    return LoginResult(user=user, session=session, token=token, csrf_token=csrf)


async def resolve_session(db: AsyncSession, settings: Settings, token: str) -> tuple[User, Session]:
    """Turn a cookie value into a user, or raise 401.

    Every rejection revokes the row on the way out where there is one, so a
    session that has gone stale cannot be revived by a later request that
    happens to arrive inside the window.
    """
    now = datetime.now(UTC)
    session = await auth_repo.get_live_session(db, hash_token(token))
    if session is None:
        raise _unauthenticated(ErrorCode.SESSION_EXPIRED, "Your session has ended. Sign in again.")

    if now - session.last_seen_at > timedelta(seconds=settings.session_idle_seconds):
        await auth_repo.revoke_session(db, session, now)
        await db.commit()
        raise _unauthenticated(
            ErrorCode.SESSION_EXPIRED, "You were signed out after a period of inactivity."
        )

    user = await users_repo.get_by_id(db, session.user_id)
    if user is None or not user.is_active:
        # Disabling an account has to end the sessions it already has, or the
        # person stays signed in for up to seven more days.
        await auth_repo.revoke_session(db, session, now)
        await db.commit()
        raise _unauthenticated(ErrorCode.ACCOUNT_DISABLED, "This account is no longer active.")

    if now - session.last_seen_at > SESSION_TOUCH_INTERVAL:
        await auth_repo.touch_session(db, session, now)
        await db.commit()

    return user, session


async def logout(db: AsyncSession, session: Session) -> None:
    await auth_repo.revoke_session(db, session, datetime.now(UTC))
    await db.commit()
    log.info("logout", session_id=str(session.id))


async def change_password(
    db: AsyncSession,
    settings: Settings,
    *,
    user: User,
    current_password: str,
    new_password: str,
    ip: str,
    user_agent: str | None,
) -> LoginResult:
    """Change the password and re-issue the session.

    Every existing session dies, the caller's included, and a new one is
    returned so the person at the keyboard stays signed in. Keeping their old
    session alive would feel kinder and would be wrong: if the reason they
    are changing their password is that someone else has their cookie, that
    someone else is sharing the very session being preserved.
    """
    if not verify_password(user.password_hash, current_password):
        raise _unauthenticated(
            ErrorCode.INVALID_CREDENTIALS, "Your current password is not correct."
        )
    _validate_new_password(settings, new_password, current=current_password)

    now = datetime.now(UTC)
    await users_repo.set_password(db, user, hash_password(new_password))
    await auth_repo.invalidate_reset_tokens(db, user.id, now)
    revoked = await auth_repo.revoke_all_for_user(db, user.id, now)

    token, csrf = new_token(), new_token()
    session = await auth_repo.create_session(
        db,
        user_id=user.id,
        token_hash=hash_token(token),
        csrf_token=csrf,
        expires_at=now + timedelta(seconds=settings.session_absolute_seconds),
        ip=ip,
        user_agent=user_agent,
    )
    await db.commit()
    log.info("password_changed", user_id=str(user.id), sessions_revoked=revoked)
    return LoginResult(user=user, session=session, token=token, csrf_token=csrf)


def _reset_context(settings: Settings, user: User, token: str) -> dict[str, object]:
    """What the `password_reset` template needs.

    The wording moved to services/mail_templates.py in SH-024, so that the
    HTML and text versions of a message cannot drift apart -- which is what
    happens the moment they live in two files.
    """
    return {
        "link": f"{settings.portal_base_url.rstrip('/')}/reset?token={token}",
        "name": user.name,
        "minutes": settings.password_reset_ttl_seconds // 60,
    }


async def request_password_reset(
    db: AsyncSession, settings: Settings, queue: TaskQueue, *, email: str
) -> None:
    """Always succeeds, whether or not the address has an account."""
    email = users_repo.normalise_email(email)
    now = datetime.now(UTC)
    user = await users_repo.get_by_email(db, email)

    # Said out loud rather than silently dropped. The silent path would be
    # worse than useless here: the examiner is told to check an inbox that
    # will stay empty, and tries again tomorrow.
    await _refuse_an_examiner(db, user)

    if user is None or not user.is_active:
        log.info("password_reset_requested_for_unknown_address", email=email)
        return

    # One send a minute per address. The caller still gets 202 -- telling them
    # they are being throttled would tell them the address exists.
    if await auth_repo.recent_reset_token_exists(db, user.id, now - RESET_SEND_INTERVAL):
        log.info("password_reset_throttled", user_id=str(user.id))
        return

    # One live link at a time. Otherwise last week's email still works.
    await auth_repo.invalidate_reset_tokens(db, user.id, now)
    token = new_token()
    await auth_repo.create_reset_token(
        db,
        user_id=user.id,
        token_hash=hash_token(token),
        expires_at=now + timedelta(seconds=settings.password_reset_ttl_seconds),
    )
    # Commit before sending. The other order risks a live link sitting in
    # someone's inbox that the database never recorded.
    await db.commit()
    # Queued, not sent. SMTP to a consumer mail host is slow and sometimes
    # rate-limited, and nobody should be watching a spinner while the API
    # waits on it. Retries and backoff are the queue's, not this function's.
    await mail_queue.queue_email(
        db,
        queue,
        to=user.email,
        template="password_reset",
        context=_reset_context(settings, user, token),
    )
    log.info("password_reset_queued", user_id=str(user.id))


async def confirm_password_reset(
    db: AsyncSession, settings: Settings, *, token: str, new_password: str
) -> None:
    now = datetime.now(UTC)
    row = await auth_repo.get_usable_reset_token(db, hash_token(token))
    user = await users_repo.get_by_id(db, row.user_id) if row is not None else None

    if row is None or user is None or not user.is_active:
        raise ProblemError(
            status.HTTP_400_BAD_REQUEST,
            ErrorCode.INVALID_TOKEN,
            "This link has expired or has already been used. Ask for a new one.",
        )

    _validate_new_password(settings, new_password)

    await users_repo.set_password(db, user, hash_password(new_password))
    await auth_repo.consume_reset_token(db, row, now)
    await auth_repo.invalidate_reset_tokens(db, user.id, now)
    # Every session, including whatever device an attacker may be holding.
    # This is the one case where signing the real person out is the point.
    revoked = await auth_repo.revoke_all_for_user(db, user.id, now)
    await db.commit()
    log.info("password_reset_completed", user_id=str(user.id), sessions_revoked=revoked)
