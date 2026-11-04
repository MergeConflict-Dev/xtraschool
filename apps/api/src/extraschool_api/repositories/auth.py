"""Queries over `sessions`, `password_reset_tokens` and `login_attempts`."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.models.auth import LoginAttempt, PasswordResetToken, Session


# --- sessions ------------------------------------------------------------
async def create_session(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    token_hash: str,
    csrf_token: str,
    expires_at: datetime,
    ip: str | None,
    user_agent: str | None,
) -> Session:
    row = Session(
        user_id=user_id,
        token_hash=token_hash,
        csrf_token=csrf_token,
        expires_at=expires_at,
        ip=ip,
        user_agent=user_agent[:400] if user_agent else None,
    )
    session.add(row)
    await session.flush()
    return row


async def get_live_session(session: AsyncSession, token_hash: str) -> Session | None:
    """A session that exists, is not revoked and is inside its absolute cap.

    The idle window is not applied here -- the service checks it, because
    exceeding it has a consequence (revoke the row) that a getter should not
    be performing.
    """
    result = await session.execute(
        select(Session).where(
            Session.token_hash == token_hash,
            Session.revoked_at.is_(None),
            Session.expires_at > func.now(),
        )
    )
    return result.scalar_one_or_none()


async def revoke_session(session: AsyncSession, row: Session, at: datetime) -> None:
    row.revoked_at = at
    session.add(row)


async def revoke_all_for_user(session: AsyncSession, user_id: uuid.UUID, at: datetime) -> int:
    """Revoke every live session for a user. Returns how many.

    Deliberately all-or-nothing. An earlier version took an
    `except_session_id` so a password change could spare the caller's own
    browser, which sounds considerate and is the wrong default: the usual
    reason to change a password is that someone else has the cookie, and the
    session being spared is the one they are sharing. The caller is issued a
    fresh session instead.
    """
    result = await session.execute(
        update(Session)
        .where(Session.user_id == user_id, Session.revoked_at.is_(None))
        .values(revoked_at=at)
    )
    return result.rowcount or 0


async def touch_session(session: AsyncSession, row: Session, at: datetime) -> None:
    row.last_seen_at = at
    session.add(row)


# --- password reset ------------------------------------------------------
async def create_reset_token(
    session: AsyncSession, *, user_id: uuid.UUID, token_hash: str, expires_at: datetime
) -> PasswordResetToken:
    row = PasswordResetToken(user_id=user_id, token_hash=token_hash, expires_at=expires_at)
    session.add(row)
    await session.flush()
    return row


async def recent_reset_token_exists(
    session: AsyncSession, user_id: uuid.UUID, since: datetime
) -> bool:
    """Has this account been sent a reset link very recently?

    This is the per-address send limit DEVELOPMENT.md section 3.8 asks for,
    enforced without a counter table: the tokens themselves are the record.
    Without it, /auth/reset/request is an unauthenticated way to send mail to
    any address that has an account, repeatedly, until the SMTP daily cap is
    gone and nobody can receive an OTP.
    """
    result = await session.execute(
        select(PasswordResetToken.id)
        .where(PasswordResetToken.user_id == user_id, PasswordResetToken.created_at >= since)
        .limit(1)
    )
    return result.scalar_one_or_none() is not None


async def get_usable_reset_token(
    session: AsyncSession, token_hash: str
) -> PasswordResetToken | None:
    result = await session.execute(
        select(PasswordResetToken).where(
            PasswordResetToken.token_hash == token_hash,
            PasswordResetToken.used_at.is_(None),
            PasswordResetToken.expires_at > func.now(),
        )
    )
    return result.scalar_one_or_none()


async def consume_reset_token(session: AsyncSession, row: PasswordResetToken, at: datetime) -> None:
    row.used_at = at
    session.add(row)


async def invalidate_reset_tokens(session: AsyncSession, user_id: uuid.UUID, at: datetime) -> None:
    """Issuing a new link, or changing the password, retires the old links.

    Otherwise a reset email from last week still works after the password has
    already been changed once.
    """
    await session.execute(
        update(PasswordResetToken)
        .where(PasswordResetToken.user_id == user_id, PasswordResetToken.used_at.is_(None))
        .values(used_at=at)
    )


# --- login attempts ------------------------------------------------------
async def record_attempt(session: AsyncSession, *, email: str, ip: str, succeeded: bool) -> None:
    session.add(LoginAttempt(email=email, ip=ip, succeeded=succeeded))


async def count_attempts_from_ip(session: AsyncSession, ip: str, since: datetime) -> int:
    result = await session.execute(
        select(func.count())
        .select_from(LoginAttempt)
        .where(LoginAttempt.ip == ip, LoginAttempt.created_at >= since)
    )
    return result.scalar_one()


async def count_failures_for_email(session: AsyncSession, email: str, since: datetime) -> int:
    result = await session.execute(
        select(func.count())
        .select_from(LoginAttempt)
        .where(
            LoginAttempt.email == email,
            LoginAttempt.succeeded.is_(False),
            LoginAttempt.created_at >= since,
        )
    )
    return result.scalar_one()


async def delete_attempts_before(session: AsyncSession, cutoff: datetime) -> int:
    result = await session.execute(delete(LoginAttempt).where(LoginAttempt.created_at < cutoff))
    return result.rowcount or 0
