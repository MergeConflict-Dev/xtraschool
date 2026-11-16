"""The organiser's Spell Bee sessions report (PT-043).

Read-only. Sessions are created by the laptop through
services/examiner_sync.py; nothing here writes one, and nothing here may,
because a row is evidence of a contest that happened.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.api.pagination import (
    OffsetParams,
    OffsetResult,
    PageParams,
    PageResult,
    Sorting,
    paginate,
    paginate_by_offset,
)
from extraschool_api.models.exam_session import ExamSession
from extraschool_api.repositories import exam_sessions as repo

#: What the report may be ordered by.
#:
#: `duration` is absent on purpose. It is `ended_at - started_at`, not a
#: column, so sorting by it means an expression the index cannot serve and a
#: full sort of every session in the system. The screen can sort the page it
#: is holding if somebody wants that; the database should not be asked to.
SORTING = Sorting(
    {
        "started_at": ExamSession.started_at,
        "ended_at": ExamSession.ended_at,
        "scope": ExamSession.scope,
        "started_level": ExamSession.started_level,
    },
    tiebreaker=ExamSession.id,
    default="-started_at",
)

#: The most sessions one export may contain.
#:
#: An xlsx is built in memory, so this is the difference between a refusal
#: with a number in it and an out-of-memory inside openpyxl. Generous enough
#: for a season across a state, and if a real export ever hits it the answer
#: is a date filter, which the same endpoint already takes.
MAX_EXPORT_ROWS = 20_000

#: And the ceiling when the per-word sheet is asked for.
#:
#: Much lower, because the second sheet is one row per word rather than per
#: session -- a few thousand contests is already a few hundred thousand rows,
#: which is a workbook Excel opens slowly and a server builds entirely in
#: memory. The summary export keeps the larger ceiling.
MAX_EXPORT_ROWS_WITH_WORDS = 2_000


@dataclass(frozen=True, slots=True)
class SessionRow:
    """A session and its totals, as one row of the report."""

    session: ExamSession
    words: int
    level_1: int
    level_2: int
    plays: int

    @property
    def duration_seconds(self) -> int:
        """Whole seconds, floored.

        A CHECK constraint guarantees `ended_at >= started_at`, so this
        cannot be negative however badly the laptop's clock behaved.
        """
        return int((self.session.ended_at - self.session.started_at).total_seconds())


async def _rows_for(session: AsyncSession, sessions: list[ExamSession]) -> list[SessionRow]:
    """Attaches the totals to a page of sessions, in the order given.

    A session with no words gets zeros rather than being dropped: an
    examiner who opened a contest and closed it again is exactly the row an
    organiser is looking for when they ask why a contest produced nothing.
    """
    counts = await repo.counts_for(session, [s.id for s in sessions])
    empty = repo.Counts()
    return [
        SessionRow(
            session=s,
            words=(c := counts.get(s.id, empty)).words,
            level_1=c.level_1,
            level_2=c.level_2,
            plays=c.plays,
        )
        for s in sessions
    ]


async def list_sessions(
    session: AsyncSession,
    *,
    params: PageParams,
    q: str | None = None,
    examiner_id: uuid.UUID | None = None,
    scope: str | None = None,
    started_level: int | None = None,
    after: datetime | None = None,
    before: datetime | None = None,
) -> tuple[PageResult[ExamSession], list[SessionRow]]:
    """One cursor page, with its totals.

    Returns the page result as well as the rows because the caller needs
    `meta` -- the next cursor and the optional total -- and rebuilding it
    from the rows would mean re-deriving the cursor by hand.
    """
    stmt = repo.listing(
        q=q,
        examiner_id=examiner_id,
        scope=scope,
        started_level=started_level,
        after=after,
        before=before,
    )
    page = await paginate(session, stmt, params=params, sorting=SORTING)
    return page, await _rows_for(session, list(page.rows))


async def list_sessions_by_page(
    session: AsyncSession,
    *,
    params: OffsetParams,
    q: str | None = None,
    examiner_id: uuid.UUID | None = None,
    scope: str | None = None,
    started_level: int | None = None,
    after: datetime | None = None,
    before: datetime | None = None,
) -> tuple[OffsetResult[ExamSession], list[SessionRow]]:
    """The same list, numbered.

    The portal's tables carry a `< 1 2 ... n >` pager (DESIGN.md 2.4), which
    a cursor cannot drive: it has to reach page 7 without having walked the
    six before it. Same reasoning as the word list, and the same helper,
    which refuses above its own row ceiling rather than letting the offset
    rot into a slow scan.
    """
    stmt = repo.listing(
        q=q,
        examiner_id=examiner_id,
        scope=scope,
        started_level=started_level,
        after=after,
        before=before,
    )
    page = await paginate_by_offset(session, stmt, params=params, sorting=SORTING)
    return page, await _rows_for(session, list(page.rows))


async def get_session(session: AsyncSession, session_id: uuid.UUID) -> SessionRow:
    """One session with the words it asked, and its totals, or a 404.

    Returns a SessionRow like the list does, rather than the bare entity, so
    the detail view's header shows the same numbers as the row that was
    clicked to reach it. Counting them a second way in the template is how
    the two end up disagreeing.

    404 rather than an empty result: the id in the URL came from a row the
    caller was just shown, so its absence means the session was never
    uploaded or has since been removed, and both are worth saying out loud.
    """
    found = await repo.get_with_words(session, session_id)
    if found is None:
        raise ProblemError(404, ErrorCode.NOT_FOUND, "No such session.")
    rows = await _rows_for(session, [found])
    return rows[0]


async def rows_for_export(
    session: AsyncSession,
    *,
    q: str | None = None,
    examiner_id: uuid.UUID | None = None,
    scope: str | None = None,
    started_level: int | None = None,
    after: datetime | None = None,
    before: datetime | None = None,
    with_words: bool = False,
) -> list[SessionRow]:
    """Every session matching the filters, newest first, capped.

    Refused rather than truncated above the cap. A spreadsheet that silently
    stops at its limit is one somebody will total up and act on.
    """
    ceiling = MAX_EXPORT_ROWS_WITH_WORDS if with_words else MAX_EXPORT_ROWS
    stmt = repo.listing(
        q=q,
        examiner_id=examiner_id,
        scope=scope,
        started_level=started_level,
        after=after,
        before=before,
    )
    sessions = await repo.all_for_export(session, stmt, limit=ceiling + 1, with_words=with_words)
    if len(sessions) > ceiling:
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            f"That is more than {ceiling:,} sessions. Narrow it with a date range"
            + (", or leave out the per-word sheet." if with_words else "."),
        )
    return await _rows_for(session, sessions)
