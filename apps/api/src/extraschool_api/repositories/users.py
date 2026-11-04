"""Queries over `users`.

Every read here excludes soft-deleted rows. That is not a convenience: a
deleted account whose row still answers `get_by_email` can still sign in, and
the bug is invisible because the happy path never exercises it.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.models.user import User


def normalise_email(email: str) -> str:
    """Lowercased and stripped, matching the CHECK constraint on the column."""
    return email.strip().lower()


async def get_by_email(session: AsyncSession, email: str) -> User | None:
    result = await session.execute(
        select(User).where(User.email == normalise_email(email), User.deleted_at.is_(None))
    )
    return result.scalar_one_or_none()


async def get_by_id(session: AsyncSession, user_id: uuid.UUID) -> User | None:
    result = await session.execute(
        select(User).where(User.id == user_id, User.deleted_at.is_(None))
    )
    return result.scalar_one_or_none()


async def create(
    session: AsyncSession,
    *,
    email: str,
    name: str,
    password_hash: str | None,
    must_change_password: bool = False,
) -> User:
    user = User(
        email=normalise_email(email),
        name=name,
        password_hash=password_hash,
        must_change_password=must_change_password,
    )
    session.add(user)
    await session.flush()  # assigns the server-generated id without committing
    return user


async def update_password_hash(session: AsyncSession, user: User, password_hash: str) -> None:
    """Replace the stored hash and nothing else.

    Separate from set_password because a rehash after a cost increase must
    not clear must_change_password -- the person has proved they know the
    old password, not that they have chosen a new one.
    """
    user.password_hash = password_hash
    session.add(user)


async def set_password(session: AsyncSession, user: User, password_hash: str) -> None:
    await update_password_hash(session, user, password_hash)
    user.must_change_password = False
    session.add(user)


async def record_login(session: AsyncSession, user: User, at: datetime) -> None:
    user.last_login_at = at
    session.add(user)
