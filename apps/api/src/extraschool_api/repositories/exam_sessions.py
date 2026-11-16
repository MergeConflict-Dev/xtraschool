"""Queries over `exam_sessions` for the organiser's report (PT-043).

These rows are a record of contests that happened, not state the portal
drove, so nothing here writes. The upload path lives in
services/examiner_sync.py and is the only thing that creates them.

**The counts are a second query, deliberately.** `paginate` builds the next
cursor by reading the sort columns off the last row, which means its
statement has to select whole entities -- a GROUP BY that returned
`(session, count, count, sum)` tuples would have nothing to read them from.
So the page is selected first and its aggregates fetched for those ids
afterwards. Two round trips per page, both indexed, against one query that
cannot be paginated at all.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload

from extraschool_api.api.filters import between, compact, in_any, search
from extraschool_api.models.exam_session import ExamSession, ExamSessionWord
from extraschool_api.models.user import User


@dataclass(frozen=True, slots=True)
class Counts:
    """What a session's words add up to.

    Levels are named rather than held in a dict keyed by level, because
    there are exactly two and a CHECK constraint says so. A dict would
    invite a template that renders whatever keys it finds and silently
    gains a column the day someone adds level 3 without a migration.
    """

    words: int = 0
    level_1: int = 0
    level_2: int = 0
    plays: int = 0


def listing(
    *,
    q: str | None = None,
    examiner_id: uuid.UUID | None = None,
    scope: str | None = None,
    started_level: int | None = None,
    after: datetime | None = None,
    before: datetime | None = None,
) -> Select[tuple[ExamSession]]:
    """The list query, without its ordering or window.

    Joined to `users` rather than left as two round trips: every row in this
    report shows an examiner's name, so the join is not optional and doing
    it per row is the N+1 that makes a 50-row page 51 queries.

    `q` searches the examiner, not the words. Somebody looking at this
    screen is asking "what did Asha run last week", and a session has no
    text of its own to match -- searching the words asked would return
    sessions for a reason the row does not show, which reads as a bug.
    """
    stmt = select(ExamSession).join(User, User.id == ExamSession.examiner_id)

    clauses = compact(
        search(q, User.name, User.email),
        in_any(ExamSession.examiner_id, [examiner_id] if examiner_id is not None else None),
        in_any(ExamSession.scope, [scope] if scope is not None else None),
        in_any(
            ExamSession.started_level,
            [started_level] if started_level is not None else None,
        ),
        # Half-open, per the helper: a `before` of midnight does not pull in
        # the session that started at midnight exactly.
        between(ExamSession.started_at, after, before),
    )
    if clauses:
        stmt = stmt.where(*clauses)

    # The examiner is read off every row, so load it with the page rather
    # than lazily on attribute access, which would emit a query per row
    # after the session has already been handed back.
    return stmt.options(joinedload(ExamSession.examiner_user))


async def counts_for(session: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, Counts]:
    """Word and replay totals for the sessions on one page.

    Returns an entry only for sessions that have words. A session with none
    is legitimate -- an examiner who opened a contest and closed it again --
    and the caller fills the gap with zeros rather than this inventing rows
    the database does not have.
    """
    if not ids:
        return {}

    stmt = (
        select(
            ExamSessionWord.session_id,
            func.count().label("words"),
            func.count().filter(ExamSessionWord.level == 1).label("level_1"),
            func.count().filter(ExamSessionWord.level == 2).label("level_2"),
            # COALESCE because SUM over no rows is NULL, and a report that
            # shows an empty cell where it means nought is a support call.
            func.coalesce(func.sum(ExamSessionWord.plays), 0).label("plays"),
        )
        .where(ExamSessionWord.session_id.in_(ids))
        .group_by(ExamSessionWord.session_id)
    )

    rows = (await session.execute(stmt)).all()
    return {
        row.session_id: Counts(
            words=row.words, level_1=row.level_1, level_2=row.level_2, plays=row.plays
        )
        for row in rows
    }


async def get_with_words(session: AsyncSession, session_id: uuid.UUID) -> ExamSession | None:
    """One session and everything asked in it, in the order it was asked.

    The relationship is already ordered by `seq`, which is the laptop's own
    numbering and the only ordering that means anything here: `asked_at`
    comes from a machine that may have been offline for hours and whose
    clock nobody checked.
    """
    stmt = (
        select(ExamSession)
        .where(ExamSession.id == session_id)
        .options(
            joinedload(ExamSession.examiner_user),
            # selectinload, not joinedload: a session can carry a hundred
            # words and joining them would repeat the session row once per
            # word for the sake of one round trip saved.
            selectinload(ExamSession.words),
        )
    )
    return (await session.execute(stmt)).unique().scalar_one_or_none()


async def all_for_export(
    session: AsyncSession,
    stmt: Select[tuple[ExamSession]],
    *,
    limit: int,
    with_words: bool = False,
) -> list[ExamSession]:
    """The same filtered list, newest first, capped.

    Capped rather than streamed because the export is built in memory as an
    xlsx; `limit` is the caller's declared ceiling so that an export of a
    whole season fails as a refusal with a number in it rather than as an
    out-of-memory somewhere in openpyxl.
    """
    if with_words:
        # One extra round trip for the whole set, not one per session.
        # Without this the export reads `session.words` outside the async
        # context and raises MissingGreenlet -- a lazy load cannot happen
        # there, so it has to be asked for here or not at all.
        stmt = stmt.options(selectinload(ExamSession.words))

    ordered = stmt.order_by(ExamSession.started_at.desc(), ExamSession.id.desc())
    rows = (await session.execute(ordered.limit(limit))).unique().scalars().all()
    return list(rows)
