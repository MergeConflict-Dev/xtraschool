"""Queries over `users`.

Every read here excludes soft-deleted rows. That is not a convenience: a
deleted account whose row still answers `get_by_email` can still sign in, and
the bug is invisible because the happy path never exercises it.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import Select, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.filters import search
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role


def normalise_email(email: str) -> str:
    """Lowercased and stripped, matching the CHECK constraint on the column."""
    return email.strip().lower()


async def get_by_email(session: AsyncSession, email: str) -> User | None:
    result = await session.execute(
        select(User).where(User.email == normalise_email(email), User.deleted_at.is_(None))
    )
    return result.scalar_one_or_none()


async def is_examiner_only(session: AsyncSession, user_id: uuid.UUID) -> bool:
    """Holds the examiner grant and no portal one.

    The desktop app's sign-in is the only thing that makes such an account,
    and `password_hash` is null on it, so it has nothing to sign in to the
    portal *with*. The portal asks this in order to say so, rather than
    letting an examiner meet "those details are not right" about a password
    they were never given, or a reset link for an account that cannot use
    one.

    Someone who is also an organiser is not examiner-only and is left alone:
    they have a password and a reason to be on the portal.
    """
    held = set(
        (
            await session.execute(
                select(RoleGrant.role).where(RoleGrant.user_id == user_id).distinct()
            )
        ).scalars()
    )
    return Role.EXAMINER in held and held == {Role.EXAMINER}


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


# --- PT-001 -----------------------------------------------------------------


def listing(
    *, q: str | None = None, role: Role | None = None, is_active: bool | None = None
) -> Select[tuple[User]]:
    """The admin table's query, without its page window.

    Returns a Select rather than rows so `paginate` owns the ordering, the
    limit and the cursor -- see api/pagination.py, which refuses a statement
    that brought its own.

    Soft-deleted rows never appear. An account that was removed is gone from
    this screen; its name survives only where an audit line quotes it.
    """
    stmt = select(User).where(User.deleted_at.is_(None))

    # Trigram ILIKE across both columns, escaped by the shared helper
    # (DEVELOPMENT.md 3.2): somebody looking for a person types either half
    # of their name or part of their address, and does not expect to have to
    # choose which.
    matches = search(q, User.name, User.email)
    if matches is not None:
        stmt = stmt.where(matches)

    if is_active is not None:
        stmt = stmt.where(User.is_active.is_(is_active))

    # Examiner-only accounts used to be hidden here, on the grounds that the
    # desktop app's sign-up makes a few dozen a season and they were noise
    # among the portal's staff. The cost was worse than the noise: an
    # administrator could not see that the account existed, so they could
    # not give it a portal role, and the people list quietly disagreed with
    # the database about who there was. An Examiners tab on the screen
    # answers the noise without hiding anybody.
    if role is not None:
        # EXISTS rather than a join: a user with the same role granted on
        # three evaluations is one person, and a join would list them three
        # times. Postgres stops at the first matching grant.
        stmt = stmt.where(
            select(RoleGrant.id)
            .where(RoleGrant.user_id == User.id, RoleGrant.role == role)
            .exists()
        )

    return stmt


async def grants_for(session: AsyncSession, user_id: uuid.UUID) -> list[RoleGrant]:
    result = await session.execute(
        select(RoleGrant)
        .where(RoleGrant.user_id == user_id)
        .order_by(RoleGrant.role, RoleGrant.evaluation_id)
    )
    return list(result.scalars().all())


async def grants_for_many(
    session: AsyncSession, user_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, list[RoleGrant]]:
    """Every listed user's grants, in one query.

    The alternative is a query per row, which on a 25-row page is 26 round
    trips to render one table -- the classic N+1, and the reason this
    function exists rather than a loop at the call site.
    """
    if not user_ids:
        return {}

    result = await session.execute(
        select(RoleGrant).where(RoleGrant.user_id.in_(user_ids)).order_by(RoleGrant.role)
    )
    by_user: dict[uuid.UUID, list[RoleGrant]] = {user_id: [] for user_id in user_ids}
    for grant in result.scalars():
        by_user[grant.user_id].append(grant)
    return by_user


async def replace_grants(
    session: AsyncSession, user_id: uuid.UUID, grants: Sequence[tuple[Role, uuid.UUID | None]]
) -> None:
    """Set a user's grants to exactly this list.

    Delete-then-insert rather than a diff. The set is small, the whole thing
    is one transaction, and a diff would have to reason about the two
    partial unique indexes -- which is where a subtle bug would leave
    somebody holding a privilege they were supposed to have lost.
    """
    await session.execute(delete(RoleGrant).where(RoleGrant.user_id == user_id))
    for role, evaluation_id in dict.fromkeys(grants):
        session.add(RoleGrant(user_id=user_id, role=role, evaluation_id=evaluation_id))
    await session.flush()


async def set_active(session: AsyncSession, user: User, active: bool) -> None:
    user.is_active = active
    session.add(user)


async def soft_delete(session: AsyncSession, user: User, at: datetime) -> None:
    """Mark the row deleted and free the address.

    The row stays because audit lines quote the name, and an audit log that
    says "deleted by <unknown>" is an audit log nobody can read. The partial
    unique index on email covers only live rows, so the address becomes
    available again -- somebody who leaves and returns can have it back.

    Grants are deliberately left. They are unreachable, because every read
    here filters deleted rows out, and removing them would lose what the
    person could do at the moment they were removed -- which is exactly what
    an audit reader asks.
    """
    user.deleted_at = at
    user.is_active = False
    session.add(user)


async def email_taken_by_other(session: AsyncSession, email: str, *, excluding: uuid.UUID) -> bool:
    result = await session.execute(
        select(User.id).where(
            User.email == normalise_email(email),
            User.deleted_at.is_(None),
            User.id != excluding,
        )
    )
    return result.first() is not None


async def count_active_admins(session: AsyncSession, *, excluding: uuid.UUID | None = None) -> int:
    """How many live accounts hold a global admin grant.

    Used to refuse the last one being removed, disabled or demoted. Without
    it the platform can be locked out of itself by one careless edit, and
    the only way back is a psql session on production.
    """
    stmt = (
        select(func.count(func.distinct(User.id)))
        .select_from(User)
        .join(RoleGrant, RoleGrant.user_id == User.id)
        .where(
            User.deleted_at.is_(None),
            User.is_active.is_(True),
            RoleGrant.role == Role.ADMIN,
            RoleGrant.evaluation_id.is_(None),
        )
    )
    if excluding is not None:
        stmt = stmt.where(User.id != excluding)
    return int((await session.execute(stmt)).scalar_one())
