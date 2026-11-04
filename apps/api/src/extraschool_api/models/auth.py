"""Sessions, password-reset tokens and the login-attempt ledger.

All three are tables rather than entries in an in-memory store, because there
is no in-memory store: ADR 0007 removed Memorystore and with it the only
shared cache. That turns out to be the better shape anyway --

* a session row can be revoked, which is what sign-out and device revoke are;
* a reset token can be marked used, which is what makes the link one-time;
* an attempt ledger survives an instance restart, and Cloud Run restarts
  constantly. An in-process counter would reset to zero on every cold start,
  which is to say the rate limit would not exist.

The cost is one small write per sign-in and one indexed count per attempt. At
this volume that is nothing; at a hundred times this volume it would still be
nothing next to the Argon2 verify it guards.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, String, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey


class Session(Base, UUIDPrimaryKey, Timestamped):
    """A signed-in browser.

    Two expiries, because they answer different questions. `expires_at` is the
    absolute cap, fixed when the session is created: after seven days you sign
    in again however active you were. The idle window is *not* stored -- it is
    `last_seen_at` plus the current setting, checked on each request -- so
    shortening the idle timeout takes effect for sessions that already exist,
    which is what you want on the day you need to shorten it.
    """

    __tablename__ = "sessions"
    __table_args__ = (Index("ix_sessions_user_id_revoked_at", "user_id", "revoked_at"),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # CASCADE: a hard-deleted user must not leave a session that still
        # authenticates. Ordinary removal is a soft delete and never reaches
        # this, but the one path that does should not be the exception.
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )
    # The cookie value's SHA-256, never the value itself.
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # Bound to the session rather than derived from it, so the CSRF check is a
    # comparison against stored state and not a second guess at the same
    # secret. Readable by JavaScript by design: the client has to echo it.
    csrf_token: Mapped[str] = mapped_column(String(64), nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Shown on the devices screen (PT-041) so an organiser can tell one
    # session from another before revoking it.
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True)  # 45 = max IPv6
    user_agent: Mapped[str | None] = mapped_column(String(400), nullable=True)


class PasswordResetToken(Base, UUIDPrimaryKey, Timestamped):
    """One-time link, 30 minutes.

    `used_at` is what makes it one-time, and it is the reason this is a table
    and not a signed stateless token: a signature proves the link came from
    us, not that it has never been followed before. The link reaches a mailbox
    and mailboxes are forwarded, backed up and breached.
    """

    __tablename__ = "password_reset_tokens"
    __table_args__ = (Index("ix_password_reset_tokens_user_id", "user_id"),)

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LoginAttempt(Base, UUIDPrimaryKey):
    """Every sign-in attempt, successful or not.

    Deliberately not Timestamped: there is no update that could ever happen to
    one of these, and an `updated_at` would invite one.

    Rows are pruned by `delete_older_than`, called opportunistically on write.
    A Cloud Tasks cron would be tidier and is not worth a queue for one DELETE
    over an indexed timestamp.
    """

    __tablename__ = "login_attempts"
    __table_args__ = (
        Index("ix_login_attempts_ip_created_at", "ip", "created_at"),
        # Partial: the per-account limit counts failures only, so a person
        # signing in correctly ten times does not lock themselves out.
        Index(
            "ix_login_attempts_email_created_at",
            "email",
            "created_at",
            postgresql_where=text("succeeded = false"),
        ),
    )

    email: Mapped[str] = mapped_column(String(320), nullable=False)
    ip: Mapped[str] = mapped_column(String(45), nullable=False)
    succeeded: Mapped[bool] = mapped_column(Boolean, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


__all__ = ["LoginAttempt", "PasswordResetToken", "Session"]
