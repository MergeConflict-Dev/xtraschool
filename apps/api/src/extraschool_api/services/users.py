"""Users and their privileges (PT-001).

The rules that are not obvious from the endpoint list:

**An account is created without a password.** `password_hash` stays null and
the person is emailed a link to choose one, reusing the reset flow from
SH-013. The alternative — an administrator inventing a temporary password and
reading it down a telephone — puts a working credential into a chat message,
an email, or a sticky note, and it is never rotated afterwards.

**The last administrator cannot be removed.** Not by deletion, not by
disabling, and not by having the grant taken away. Every one of those is a
single click that locks the platform out of itself, and the only way back is
a psql session against production.

**Soft delete keeps the row.** Audit lines quote the name, and an audit log
full of "deleted by <unknown>" is one nobody can read.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.api.pagination import (
    OffsetParams,
    OffsetResult,
    PageParams,
    PageResult,
    Sorting,
    paginate,
    paginate_by_offset,
)
from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.examiner import ExaminerDevice
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.repositories import users as repo
from extraschool_api.security.permissions import Role
from extraschool_api.services import audit, examiner_auth
from extraschool_api.services import auth as auth_service
from extraschool_api.services.tasks import TaskQueue
from extraschool_api.settings import Settings

log = structlog.get_logger()

SORTING = Sorting(
    {
        "name": User.name,
        "email": User.email,
        "created_at": User.created_at,
    },
    tiebreaker=User.id,
    default="name",
)
#: `last_login_at` is deliberately absent. It is nullable -- an account that
#: has never been used has none -- and keyset pagination over a nullable
#: column silently drops rows, which `Sorting` refuses outright rather than
#: letting it happen. Sorting a table by "last seen" needs an expression
#: that cannot be null (COALESCE to epoch, say); it belongs with PT-002,
#: which is the screen that would ask for it.


@dataclass(frozen=True)
class GrantIn:
    role: Role
    evaluation_id: uuid.UUID | None = None


def _conflict(email: str) -> ProblemError:
    return ProblemError(
        409,
        ErrorCode.CONFLICT,
        f"{email} already has an account. Search for it rather than creating another.",
    )


async def _refuse_if_last_admin(
    db: AsyncSession, user: User, *, action: str, keeping_admin: bool = False
) -> None:
    """Stop a change that would leave nobody able to administer the platform.

    `keeping_admin` is for a grants update that still includes global admin:
    the count has to ignore this user either way, because they are about to
    stop being one unless the new set says otherwise.
    """
    if keeping_admin:
        return

    others = await repo.count_active_admins(db, excluding=user.id)
    if others > 0:
        return

    held = await repo.grants_for(db, user.id)
    is_admin = any(g.role == Role.ADMIN and g.evaluation_id is None for g in held)
    if not is_admin:
        return

    raise ProblemError(
        409,
        ErrorCode.CONFLICT,
        f"{user.name} is the only administrator left, so they cannot be {action}. "
        "Make somebody else an administrator first.",
    )


async def list_users(
    db: AsyncSession,
    *,
    params: PageParams,
    q: str | None = None,
    role: Role | None = None,
    is_active: bool | None = None,
) -> tuple[PageResult[User], dict[uuid.UUID, list[RoleGrant]]]:
    """One page of users, with their grants.

    The grants come back separately rather than as a relationship, so they
    are fetched in a single extra query for the whole page instead of one
    per row.
    """
    page = await paginate(
        db, repo.listing(q=q, role=role, is_active=is_active), params=params, sorting=SORTING
    )
    grants = await repo.grants_for_many(db, [user.id for user in page.rows])
    return page, grants


async def list_users_by_page(
    db: AsyncSession,
    *,
    params: OffsetParams,
    q: str | None = None,
    role: Role | None = None,
    is_active: bool | None = None,
) -> tuple[OffsetResult[User], dict[uuid.UUID, list[RoleGrant]]]:
    """The same list, numbered.

    Added for PT-002. The users screen is the admin table DEVELOPMENT.md 3.2
    makes the offset exception for: an administrator looking for one person
    jumps to a page, and a cursor cannot express "page 7" without having
    walked the six before it. `paginate_by_offset` refuses above its row
    ceiling, which is the guard that stops this spreading somewhere it
    does not belong -- see the number and the measurement behind it in
    api/pagination.py rather than repeating it here, where it would go
    stale the next time somebody measures.
    """
    page = await paginate_by_offset(
        db, repo.listing(q=q, role=role, is_active=is_active), params=params, sorting=SORTING
    )
    grants = await repo.grants_for_many(db, [user.id for user in page.rows])
    return page, grants


async def get_user(db: AsyncSession, user_id: uuid.UUID) -> tuple[User, list[RoleGrant]]:
    user = await repo.get_by_id(db, user_id)
    if user is None:
        raise not_found("That user")
    return user, await repo.grants_for(db, user_id)


async def create_user(
    db: AsyncSession,
    settings: Settings,
    queue: TaskQueue,
    *,
    email: str,
    name: str,
    grants: Sequence[GrantIn],
) -> tuple[User, list[RoleGrant]]:
    """Create an account and invite the person to set a password.

    No password is generated. The account is unusable until they follow the
    emailed link, which is the point: a credential an administrator chose is
    a credential two people know.
    """
    email = repo.normalise_email(email)
    if await repo.get_by_email(db, email) is not None:
        raise _conflict(email)

    user = await repo.create(
        db,
        email=email,
        name=name.strip(),
        password_hash=None,
        # True even though there is no password to change. It keeps anyone
        # who somehow acquires a session out of the rest of the API until
        # they have been through the reset flow.
        must_change_password=True,
    )
    pairs = [(g.role, g.evaluation_id) for g in grants]
    await repo.replace_grants(db, user.id, pairs)
    audit.note(
        db,
        "user.created",
        evaluation_id=None,
        target=_who(user),
        roles=await _grant_words(db, pairs),
    )
    await db.commit()

    log.info("user_created", user_id=str(user.id), roles=[g.role.value for g in grants])

    # Reuses the reset flow, which already rate-limits, invalidates older
    # links and queues rather than sends. It commits internally, which is
    # why the account is committed first: a link in somebody's inbox for an
    # account the database never recorded is the worse failure.
    await auth_service.request_password_reset(db, settings, queue, email=email)

    return user, await repo.grants_for(db, user.id)


async def update_user(
    db: AsyncSession, user_id: uuid.UUID, *, name: str | None = None, email: str | None = None
) -> tuple[User, list[RoleGrant]]:
    user = await repo.get_by_id(db, user_id)
    if user is None:
        raise not_found("That user")

    before = {"name": user.name, "email": user.email}
    if name is not None:
        user.name = name.strip()

    if email is not None:
        email = repo.normalise_email(email)
        if email != user.email:
            if await repo.email_taken_by_other(db, email, excluding=user.id):
                raise _conflict(email)
            # Changing the address changes how they sign in, so any live
            # reset link for the old one must stop working.
            user.email = email
            log.info("user_email_changed", user_id=str(user.id))

    after = {"name": user.name, "email": user.email}
    changed = {key: [before[key], after[key]] for key in before if before[key] != after[key]}
    if changed:
        audit.note(db, "user.edited", evaluation_id=None, target=_who(user), changed=changed)
    db.add(user)
    await db.commit()
    return user, await repo.grants_for(db, user.id)


async def set_active(db: AsyncSession, user_id: uuid.UUID, active: bool) -> User:
    user = await repo.get_by_id(db, user_id)
    if user is None:
        raise not_found("That user")

    if not active:
        await _refuse_if_last_admin(db, user, action="disabled")

    was_active = user.is_active
    await repo.set_active(db, user, active)
    if was_active != active:
        audit.note(
            db,
            "user.enabled" if active else "user.disabled",
            evaluation_id=None,
            target=_who(user),
        )
    await db.commit()
    log.info("user_active_changed", user_id=str(user.id), is_active=active)
    return user


async def delete_user(db: AsyncSession, user_id: uuid.UUID) -> User:
    user = await repo.get_by_id(db, user_id)
    if user is None:
        raise not_found("That user")

    await _refuse_if_last_admin(db, user, action="removed")
    roles = await _grant_words(
        db, [(g.role, g.evaluation_id) for g in await repo.grants_for(db, user.id)]
    )
    await repo.soft_delete(db, user, datetime.now(UTC))
    audit.note(db, "user.removed", evaluation_id=None, target=_who(user), roles=roles or None)
    await db.commit()
    log.info("user_deleted", user_id=str(user.id))
    return user


def _who(user: User) -> str:
    """How an audit line names the person it is about."""
    return f"{user.name} ({user.email})"


async def _grant_words(
    db: AsyncSession, grants: Sequence[tuple[Role | str, uuid.UUID | None]]
) -> list[str]:
    """Grants as an audit line shows them: "Admin", "Organiser on Drawing 2026".

    By contest name rather than id: an id in a log is a lookup the reader
    has to make, and the contest may be deleted by the time they make it.
    """
    ids = {evaluation_id for _, evaluation_id in grants if evaluation_id is not None}
    names: dict[uuid.UUID, str] = {}
    if ids:
        rows = await db.execute(
            select(Evaluation.id, Evaluation.name, Evaluation.year).where(Evaluation.id.in_(ids))
        )
        names = {row[0]: f"{row[1]} {row[2]}" for row in rows.all()}
    words = []
    for role, evaluation_id in grants:
        label = Role(role).value.capitalize()
        if evaluation_id is not None:
            label += f" on {names.get(evaluation_id, str(evaluation_id))}"
        words.append(label)
    return sorted(words)


async def _refuse_unknown_evaluations(db: AsyncSession, grants: Sequence[GrantIn]) -> None:
    """A grant must name a contest that exists.

    `role_grants.evaluation_id` has had a foreign key since PT-003, so this
    is the difference between a sentence an administrator can act on and a
    500 from an IntegrityError. Before the key existed the row was simply
    written, and a grant pointing at nothing sat in the table authorising
    nothing -- which is the worse of the two failures, because it looks like
    a privilege somebody has been given.
    """
    wanted = {g.evaluation_id for g in grants if g.evaluation_id is not None}
    if not wanted:
        return

    found = set(
        (await db.execute(select(Evaluation.id).where(Evaluation.id.in_(wanted)))).scalars()
    )
    missing = sorted(str(one) for one in wanted - found)
    if missing:
        raise ProblemError(
            404,
            ErrorCode.NOT_FOUND,
            f"No contest with id {missing[0]}. A role can only be given on one that exists.",
        )


async def replace_grants(
    db: AsyncSession, user_id: uuid.UUID, grants: Sequence[GrantIn]
) -> tuple[User, list[RoleGrant]]:
    user = await repo.get_by_id(db, user_id)
    if user is None:
        raise not_found("That user")

    keeps_admin = any(g.role == Role.ADMIN and g.evaluation_id is None for g in grants)
    await _refuse_if_last_admin(db, user, action="demoted", keeping_admin=keeps_admin)
    await _refuse_unknown_evaluations(db, grants)

    before = await _grant_words(
        db, [(g.role, g.evaluation_id) for g in await repo.grants_for(db, user_id)]
    )
    pairs = [(g.role, g.evaluation_id) for g in grants]
    after = await _grant_words(db, pairs)
    await repo.replace_grants(db, user_id, pairs)
    if before != after:
        audit.note(
            db,
            "roles.changed",
            evaluation_id=None,
            target=_who(user),
            removed=[one for one in before if one not in after] or None,
            added=[one for one in after if one not in before] or None,
        )
    await db.commit()
    log.info(
        "user_grants_replaced",
        user_id=str(user.id),
        roles=sorted({g.role.value for g in grants}),
    )
    return user, await repo.grants_for(db, user_id)


# --- examiner devices (PT-041) ----------------------------------------------


async def list_devices(db: AsyncSession, user_id: uuid.UUID) -> list[ExaminerDevice]:
    """Newest first: the laptop somebody is asking about is the recent one."""
    result = await db.execute(
        select(ExaminerDevice)
        .where(ExaminerDevice.user_id == user_id)
        .order_by(ExaminerDevice.last_seen_at.desc())
    )
    return list(result.scalars().all())


async def revoke_device(
    db: AsyncSession, user_id: uuid.UUID, device_id: uuid.UUID
) -> ExaminerDevice:
    """Revoke one device, and the sessions it holds.

    Scoped to the user in the path rather than looked up by id alone, so a
    mistyped id cannot sign out somebody else's laptop.
    """
    device = (
        await db.execute(
            select(ExaminerDevice).where(
                ExaminerDevice.id == device_id, ExaminerDevice.user_id == user_id
            )
        )
    ).scalar_one_or_none()

    if device is None:
        raise not_found("That device")

    if device.revoked_at is None:
        owner = await repo.get_by_id(db, user_id)
        audit.note(
            db,
            "device.revoked",
            evaluation_id=None,
            target=_who(owner) if owner else str(user_id),
            device=f"{device.name} ({device.platform})",
        )
    # Commits, and the line with it.
    await examiner_auth.revoke_device(db, device)
    return device
