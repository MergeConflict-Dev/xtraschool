"""Contests: creating them, finding them, and ending them (PT-003).

The lifecycle is the part worth reading. Three statuses and three verbs:

    open ──finalise──> finalised ──reopen──> open
      │                    │                   ▲
      └───────archive──────┴──────archive──────┤
                           archived ──reopen───┘

`reopen` is the inverse of both, deliberately. The acceptance names archive,
finalise and reopen and nothing else, which would leave archiving a one-way
door -- and a one-way door reached by a mis-click on a list of contests is
the kind of thing that turns into a support request and a hand-written SQL
update. One verb undoes both, and both land in the same place.

What this module does *not* enforce: that a contest is ready to be
finalised. "Every entry has been checked by a person" is the rule somebody
will eventually want, and it cannot be written yet because entries do not
exist until PT-012. It belongs here when they do, not in a screen.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import structlog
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
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.repositories import evaluations as repo
from extraschool_api.services import audit

log = structlog.get_logger()

#: What the list may be ordered by.
#:
#: "Last activity" is in DESIGN.md's table and is deliberately absent: it
#: means the most recent entry, mark or audit line, none of which exist yet.
#: Adding it as `updated_at` would answer a different question with the same
#: label -- a contest renamed this morning would sort above one that marked
#: four hundred sheets yesterday.
SORTING = Sorting(
    {
        "created_at": Evaluation.created_at,
        "name": Evaluation.name,
        "year": Evaluation.year,
    },
    tiebreaker=Evaluation.id,
    default="-created_at",
)

#: How many pinned-or-recent contests the landing screen shows. Short on
#: purpose: a shortcut list that needs scrolling is a second list.
SHORTLIST_LIMIT = 8


def _conflict(name: str, year: int) -> ProblemError:
    return ProblemError(
        409,
        ErrorCode.CONFLICT,
        f"There is already a contest called {name} in {year}. "
        "Open that one, or give this a name that tells them apart.",
    )


async def _require(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await repo.get(db, evaluation_id)
    if evaluation is None:
        raise not_found("That contest")
    return evaluation


# ---------------------------------------------------------------- reading


async def list_evaluations(
    db: AsyncSession,
    *,
    params: PageParams,
    visible: set[uuid.UUID] | None,
    q: str | None = None,
    year: int | None = None,
    module: Module | None = None,
    status: EvaluationStatus | None = None,
) -> PageResult[Evaluation]:
    return await paginate(
        db,
        repo.listing(
            q=q,
            year=year,
            module=module.value if module else None,
            status=status.value if status else None,
            visible=visible,
        ),
        params=params,
        sorting=SORTING,
    )


async def list_evaluations_by_page(
    db: AsyncSession,
    *,
    params: OffsetParams,
    visible: set[uuid.UUID] | None,
    q: str | None = None,
    year: int | None = None,
    module: Module | None = None,
    status: EvaluationStatus | None = None,
) -> OffsetResult[Evaluation]:
    """The same list, numbered. PT-004's table is an admin table (3.2)."""
    return await paginate_by_offset(
        db,
        repo.listing(
            q=q,
            year=year,
            module=module.value if module else None,
            status=status.value if status else None,
            visible=visible,
        ),
        params=params,
        sorting=SORTING,
    )


async def get_evaluation(
    db: AsyncSession, evaluation_id: uuid.UUID, *, opened_by: uuid.UUID | None = None
) -> Evaluation:
    """One contest, and a note that this person just opened it.

    The note is what makes "recent" work without a screen having to ask for
    it, and it is why this takes the reader's id. A list that someone had to
    remember to maintain would be wrong within a week.
    """
    evaluation = await _require(db, evaluation_id)
    if opened_by is not None:
        await repo.touch_opened(db, opened_by, evaluation_id)
        await db.commit()
    return evaluation


async def shortlist(
    db: AsyncSession, user_id: uuid.UUID, *, visible: set[uuid.UUID] | None
) -> list[tuple[Evaluation, bool]]:
    """Pinned first, then recently opened. `(evaluation, pinned)` pairs."""
    rows = (await db.execute(repo.shortlist(user_id, visible=visible).limit(SHORTLIST_LIMIT))).all()
    return [(evaluation, bookmark.pinned_at is not None) for evaluation, bookmark in rows]


# ---------------------------------------------------------------- writing


async def create_evaluation(
    db: AsyncSession,
    *,
    name: str,
    year: int,
    module: Module,
    theme: str | None = None,
    description: str | None = None,
    created_by: uuid.UUID | None = None,
) -> Evaluation:
    name = " ".join(name.split())
    if await repo.find_by_name_year(db, name, year):
        raise _conflict(name, year)

    evaluation = Evaluation(
        name=name,
        year=year,
        module=module.value,
        theme=theme,
        description=description,
        status=EvaluationStatus.OPEN.value,
        created_by_id=created_by,
    )
    db.add(evaluation)
    await db.flush()
    audit.note(
        db,
        "contest.created",
        evaluation_id=evaluation.id,
        target=f"{name} {year}",
        module=module.value,
        theme=theme,
    )
    await db.commit()
    await db.refresh(evaluation)
    log.info("evaluation_created", evaluation_id=str(evaluation.id), module=module.value)
    return evaluation


async def update_evaluation(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    *,
    name: str | None = None,
    year: int | None = None,
    theme: str | None = None,
    description: str | None = None,
    clear_theme: bool = False,
) -> Evaluation:
    """Rename, re-year, re-theme.

    The module is not changeable. A drawing contest and a handwriting one
    are scored by different code against different rubrics, and switching
    after entries exist would leave marks that nothing can explain. Making
    a new contest is the honest answer.
    """
    evaluation = await _require(db, evaluation_id)
    if evaluation.status == EvaluationStatus.ARCHIVED.value:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            f"{evaluation.name} is archived. Reopen it before changing anything.",
        )

    before = {
        "name": evaluation.name,
        "year": evaluation.year,
        "theme": evaluation.theme,
        "description": evaluation.description,
    }
    next_name = " ".join(name.split()) if name is not None else evaluation.name
    next_year = year if year is not None else evaluation.year
    renamed = (next_name, next_year) != (evaluation.name, evaluation.year)
    if renamed and await repo.find_by_name_year(db, next_name, next_year, exclude_id=evaluation.id):
        raise _conflict(next_name, next_year)

    evaluation.name = next_name
    evaluation.year = next_year
    if description is not None:
        evaluation.description = description
    if clear_theme:
        evaluation.theme = None
    elif theme is not None:
        if evaluation.module != Module.DRAWING.value:
            raise ProblemError(
                409,
                ErrorCode.CONFLICT,
                "Only a drawing contest has a theme. A handwriting contest's "
                "passage lives with its rubric.",
            )
        evaluation.theme = theme

    after = {
        "name": evaluation.name,
        "year": evaluation.year,
        "theme": evaluation.theme,
        "description": evaluation.description,
    }
    changed = {key: [before[key], after[key]] for key in before if before[key] != after[key]}
    if changed:
        audit.note(
            db,
            "contest.edited",
            evaluation_id=evaluation.id,
            target=f"{evaluation.name} {evaluation.year}",
            changed=changed,
        )
    await db.commit()
    await db.refresh(evaluation)
    return evaluation


async def finalise(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await _require(db, evaluation_id)
    if evaluation.status == EvaluationStatus.FINALISED.value:
        return evaluation  # already there; saying so twice helps nobody
    if evaluation.status == EvaluationStatus.ARCHIVED.value:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            f"{evaluation.name} is archived. Reopen it before finalising.",
        )

    evaluation.status = EvaluationStatus.FINALISED.value
    evaluation.finalised_at = datetime.now(UTC)
    audit.note(db, "contest.finalised", evaluation_id=evaluation.id, target=evaluation.name)
    await db.commit()
    await db.refresh(evaluation)
    log.info("evaluation_finalised", evaluation_id=str(evaluation.id))
    return evaluation


async def archive(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    """Put it away. Reversible with `reopen`.

    Allowed from finalised as well as open, and the timestamps are cleared
    so that status and column agree -- the CHECK constraints in the model
    insist on it, and the audit log is where "it was finalised on the 4th"
    belongs.
    """
    evaluation = await _require(db, evaluation_id)
    if evaluation.status == EvaluationStatus.ARCHIVED.value:
        return evaluation

    was = evaluation.status
    evaluation.status = EvaluationStatus.ARCHIVED.value
    evaluation.archived_at = datetime.now(UTC)
    evaluation.finalised_at = None
    audit.note(db, "contest.archived", evaluation_id=evaluation.id, target=evaluation.name, was=was)
    await db.commit()
    await db.refresh(evaluation)
    log.info("evaluation_archived", evaluation_id=str(evaluation.id))
    return evaluation


async def reopen(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    """Back to open, from finalised or from archived.

    Re-entering the name is the one thing that can fail: a contest archived
    in March frees its name, and something else may have taken it since.
    Better a 409 naming the other contest than two rows a person has to tell
    apart by their id.
    """
    evaluation = await _require(db, evaluation_id)
    if evaluation.status == EvaluationStatus.OPEN.value:
        return evaluation

    if evaluation.status == EvaluationStatus.ARCHIVED.value:
        clash = await repo.find_by_name_year(
            db, evaluation.name, evaluation.year, exclude_id=evaluation.id
        )
        if clash is not None:
            raise _conflict(evaluation.name, evaluation.year)

    was = evaluation.status
    evaluation.status = EvaluationStatus.OPEN.value
    evaluation.finalised_at = None
    evaluation.archived_at = None
    audit.note(db, "contest.reopened", evaluation_id=evaluation.id, target=evaluation.name, was=was)
    await db.commit()
    await db.refresh(evaluation)
    log.info("evaluation_reopened", evaluation_id=str(evaluation.id))
    return evaluation


async def set_pinned(
    db: AsyncSession, evaluation_id: uuid.UUID, user_id: uuid.UUID, *, pinned: bool
) -> Evaluation:
    evaluation = await _require(db, evaluation_id)
    await repo.set_pinned(db, user_id, evaluation_id, pinned=pinned)
    await db.commit()
    return evaluation


__all__ = [
    "SHORTLIST_LIMIT",
    "SORTING",
    "archive",
    "create_evaluation",
    "finalise",
    "get_evaluation",
    "list_evaluations",
    "list_evaluations_by_page",
    "reopen",
    "set_pinned",
    "shortlist",
    "update_evaluation",
]
