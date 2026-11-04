"""The user account.

One table for everyone -- portal staff and Spell Bee examiners alike. An
examiner has no password at all (they sign in with an emailed OTP, ADR 0003),
which is why `password_hash` is nullable rather than holding a sentinel that
something would eventually try to verify against.

Roles are deliberately absent. DEVELOPMENT.md section 3.3 puts them in
`role_grants` as `(user, role, evaluation_id|null)`, because a user's rights
differ per evaluation; a column here would have to be unlearned. SH-014 adds
that table.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, Index, String, text
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey


class User(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "users"
    __table_args__ = (
        # Addresses are compared lowercased, so the database stores them that
        # way and refuses anything else. The alternative -- normalising only
        # in the service -- holds right up until the first row arrives from a
        # migration, a seed script or psql, after which two accounts exist
        # for one person and only one of them can sign in.
        CheckConstraint("email = lower(email)", name="email_is_lowercase"),
        # Partial, so a soft-deleted account releases its address. The row
        # stays for the audit log (PT-001 keeps the name on old entries); it
        # is not meant to be restored, and holding the address hostage would
        # mean a person who leaves and returns can never have it back.
        Index(
            "uq_users_email_active",
            "email",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
        ),
    )

    email: Mapped[str] = mapped_column(String(320), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # Null for examiners, who have no password to verify.
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("true"))
    # Set when an administrator creates or resets the account. Enforced by the
    # current-user dependency, not merely reported to the client, so a portal
    # that forgets to route to the change screen still cannot proceed.
    must_change_password: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<User {self.email}>"


__all__ = ["User"]
