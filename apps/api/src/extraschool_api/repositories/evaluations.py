"""Queries over `evaluations` (PT-003).

The one thing here that is not ordinary CRUD is `visible_to`, and it is the
reason this module exists rather than the service holding the statements.
Read its docstring before adding anything that lists evaluations.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import Select, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.filters import compact, search
from extraschool_api.models.evaluation import Evaluation, EvaluationBookmark
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.security.permissions import Permission, Role, allows


async def get(session: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation | None:
    result = await session.execute(select(Evaluation).where(Evaluation.id == evaluation_id))
    return result.scalar_one_or_none()


async def find_by_name_year(
    session: AsyncSession, name: str, year: int, *, exclude_id: uuid.UUID | None = None
) -> Evaluation | None:
    """The row `uq_evaluations_name_year_active` would collide with.

    Checked in the service so a duplicate is a 409 naming the contest that
    already holds the name, rather than an IntegrityError surfacing as a
    500. The index stays the real guard -- two requests can pass this at the
    same instant -- but the common case gets a sentence somebody can act on.
    """
    stmt = select(Evaluation).where(
        Evaluation.name.ilike(name),
        Evaluation.year == year,
        Evaluation.status != "archived",
    )
    if exclude_id is not None:
        stmt = stmt.where(Evaluation.id != exclude_id)
    return (await session.execute(stmt)).scalars().first()


async def visible_to(session: AsyncSession, user_id: uuid.UUID) -> set[uuid.UUID] | None:
    """Which evaluations this person may see. `None` means every one.

    This is the half of the permission model that a list endpoint has to do
    for itself, and getting it wrong fails in both directions.

    `require(EVALUATIONS_READ)` works for `GET /evaluations/{evaluation_id}`
    because the route names the evaluation, so `load_roles` can consult a
    grant scoped to it. The list route names nothing, so `load_roles` sees
    global grants only -- and an Evaluator whose single grant is on one
    contest would be refused the list outright and have no way to reach the
    contest they were brought in for.

    The other direction is worse and is the reason this returns a set rather
    than a boolean: listing everything for anyone who holds any grant
    anywhere would show a judge brought in for one district the name, theme
    and student count of every other contest on the platform.

    One query. It runs on every page of the list.
    """
    return await where_allowed(session, user_id, Permission.EVALUATIONS_READ)


async def where_allowed(
    session: AsyncSession, user_id: uuid.UUID, permission: Permission
) -> set[uuid.UUID] | None:
    """The evaluations in which this person holds `permission`. `None` is all.

    `visible_to` for any permission: global search (PT-034) asks it for
    entries:read, because seeing a contest's name is not the same as being
    allowed to see the children in it.
    """
    rows = (
        await session.execute(
            select(RoleGrant.role, RoleGrant.evaluation_id).where(RoleGrant.user_id == user_id)
        )
    ).all()

    scoped: set[uuid.UUID] = set()
    for raw_role, evaluation_id in rows:
        role = Role(raw_role)
        if not allows(frozenset({role}), permission):
            continue
        if evaluation_id is None:
            # A global grant reads all of them, including ones created after
            # the grant was made.
            return None
        scoped.add(evaluation_id)
    return scoped


def listing(
    *,
    q: str | None = None,
    year: int | None = None,
    module: str | None = None,
    status: str | None = None,
    visible: set[uuid.UUID] | None = None,
) -> Select[tuple[Evaluation]]:
    """The list statement, before paging.

    `status` has no default and `archived` is not hidden unless asked. The
    screen filters it, which is a decision about a screen; a repository that
    quietly dropped rows would make "where did my contest go" a question
    nobody could answer from the code.
    """
    clauses = compact(
        # Theme as well as name: "the village one" is how people refer to a
        # drawing contest, and the theme is the only place that word appears.
        search(q, Evaluation.name, Evaluation.theme),
        Evaluation.year == year if year is not None else None,
        Evaluation.module == module if module is not None else None,
        Evaluation.status == status if status is not None else None,
    )
    stmt = select(Evaluation).where(*clauses)
    if visible is not None:
        # An empty set is not "no filter". Someone with no grant at all sees
        # nothing, and `in_([])` is the statement that says so.
        stmt = stmt.where(Evaluation.id.in_(visible))
    return stmt


# ------------------------------------------------------------------ bookmarks


async def bookmarks_for(
    session: AsyncSession, user_id: uuid.UUID, evaluation_ids: list[uuid.UUID]
) -> dict[uuid.UUID, EvaluationBookmark]:
    """One query for a page of rows, rather than one per row."""
    if not evaluation_ids:
        return {}
    rows = (
        await session.execute(
            select(EvaluationBookmark).where(
                EvaluationBookmark.user_id == user_id,
                EvaluationBookmark.evaluation_id.in_(evaluation_ids),
            )
        )
    ).scalars()
    return {row.evaluation_id: row for row in rows}


async def touch_opened(session: AsyncSession, user_id: uuid.UUID, evaluation_id: uuid.UUID) -> None:
    """Record that this person opened this contest, now.

    An upsert, because the row may exist from a pin. Writing the timestamp
    without touching `pinned_at` matters: opening something must never
    unpin it.
    """
    now = datetime.now(UTC)
    stmt = (
        insert(EvaluationBookmark)
        .values(user_id=user_id, evaluation_id=evaluation_id, last_opened_at=now)
        .on_conflict_do_update(
            index_elements=[EvaluationBookmark.user_id, EvaluationBookmark.evaluation_id],
            set_={"last_opened_at": now},
        )
    )
    await session.execute(stmt)


async def set_pinned(
    session: AsyncSession, user_id: uuid.UUID, evaluation_id: uuid.UUID, *, pinned: bool
) -> None:
    """Pin or unpin, leaving `last_opened_at` alone for the same reason."""
    value = datetime.now(UTC) if pinned else None
    stmt = (
        insert(EvaluationBookmark)
        .values(user_id=user_id, evaluation_id=evaluation_id, pinned_at=value)
        .on_conflict_do_update(
            index_elements=[EvaluationBookmark.user_id, EvaluationBookmark.evaluation_id],
            set_={"pinned_at": value},
        )
    )
    await session.execute(stmt)


def shortlist(
    user_id: uuid.UUID, *, visible: set[uuid.UUID] | None
) -> Select[tuple[Evaluation, EvaluationBookmark]]:
    """Pinned first, then recently opened. What the landing screen shows.

    An inner join, not an outer one: a contest nobody has pinned or opened
    does not belong on a shortlist of the two. Archived rows are excluded
    here, unlike in `listing` -- a shortcut to something put away is a
    shortcut nobody wants back.
    """
    stmt = (
        select(Evaluation, EvaluationBookmark)
        .join(
            EvaluationBookmark,
            (EvaluationBookmark.evaluation_id == Evaluation.id)
            & (EvaluationBookmark.user_id == user_id),
        )
        .where(
            Evaluation.status != "archived",
            (EvaluationBookmark.pinned_at.is_not(None))
            | (EvaluationBookmark.last_opened_at.is_not(None)),
        )
        .order_by(
            # Pinned above recent. nulls_last puts the unpinned below every
            # pin without a second query or a sort in Python.
            EvaluationBookmark.pinned_at.desc().nulls_last(),
            EvaluationBookmark.last_opened_at.desc().nulls_last(),
        )
    )
    if visible is not None:
        stmt = stmt.where(Evaluation.id.in_(visible))
    return stmt
