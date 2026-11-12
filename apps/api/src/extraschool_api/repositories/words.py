"""Queries over `words`.

Every read here excludes soft-deleted rows unless it says otherwise in its
name. A withdrawn word that still answers `get` can still be edited, still
appears in a list, and still gets drawn in a contest -- and the bug is
invisible, because the happy path never asks for one.

Nothing in this module sets `version`. A database trigger does, on every
insert and update, which is the only way the sync contract survives PT-048's
bulk import and the occasional fix applied in psql. See models/word.py.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.filters import between, compact, in_any, search
from extraschool_api.models.word import POOL_FOR, Scope, Word


def normalise(word: str) -> str:
    """Trimmed, and collapsed to single spaces.

    The CHECK constraint refuses an untrimmed value, so this is not merely
    tidiness: a trailing space from an Excel cell would be a 500 from the
    database rather than a rejected row with a reason.
    """
    return " ".join(word.split())


async def get(session: AsyncSession, word_id: uuid.UUID) -> Word | None:
    result = await session.execute(
        select(Word).where(Word.id == word_id, Word.deleted_at.is_(None))
    )
    return result.scalar_one_or_none()


async def get_including_deleted(session: AsyncSession, word_id: uuid.UUID) -> Word | None:
    """For the audit trail and for PT-042's sync, which must see withdrawals."""
    result = await session.execute(select(Word).where(Word.id == word_id))
    return result.scalar_one_or_none()


async def find_by_spelling(
    session: AsyncSession, word: str, *, exclude_id: uuid.UUID | None = None
) -> Word | None:
    """The row that `uq_words_word_active` would collide with.

    Checked in the service so a duplicate is a 409 naming the existing word
    rather than an IntegrityError surfacing as a 500. The constraint stays
    the real guard -- two requests can pass this check at the same instant --
    but the common case gets a message somebody can act on.
    """
    stmt = select(Word).where(
        Word.word.ilike(normalise(word)),
        Word.deleted_at.is_(None),
    )
    if exclude_id is not None:
        stmt = stmt.where(Word.id != exclude_id)
    return (await session.execute(stmt)).scalar_one_or_none()


def listing(
    *,
    q: str | None = None,
    level: int | None = None,
    class_number: int | None = None,
    scope: Scope | None = None,
    updated_since: datetime | None = None,
    include_deleted: bool = False,
) -> Select[tuple[Word]]:
    """The list query, without its ordering or window.

    Returns a statement rather than rows: `paginate` owns the ORDER BY, the
    LIMIT and the cursor predicate, and a repository that applied its own
    would hand back a page that disagrees with its own cursor.

    `scope` filters by what an examiner running that contest would actually
    draw, not by string equality -- asking for `national` includes the words
    marked `both`, because those are national words too. Equality here would
    quietly hide every shared word from the one screen used to check the
    national list is complete.
    """
    stmt = select(Word)
    if not include_deleted:
        stmt = stmt.where(Word.deleted_at.is_(None))

    clauses = compact(
        search(q, Word.word, Word.meaning),
        in_any(Word.level, [level] if level is not None else None),
        # Exact, unlike scope: a class 4 contest draws class 4 words and
        # nothing else. A word with no class matches no filter and is never
        # drawn, which is what makes an unassigned word visible.
        in_any(Word.class_number, [class_number] if class_number is not None else None),
        in_any(Word.scope, [s.value for s in POOL_FOR[scope]] if scope is not None else None),
        between(Word.updated_at, updated_since),
    )
    return stmt.where(*clauses) if clauses else stmt


async def create(
    session: AsyncSession,
    *,
    word: str,
    meaning: str | None,
    level: int,
    scope: Scope,
    class_number: int | None = None,
) -> Word:
    row = Word(
        word=normalise(word),
        meaning=meaning.strip() if meaning else None,
        level=level,
        class_number=class_number,
        scope=scope.value,
    )
    session.add(row)
    # Assigns the id and, via the trigger, the version -- without committing.
    await session.flush()
    await session.refresh(row)
    return row


async def soft_delete(session: AsyncSession, row: Word, at: datetime) -> Word:
    """Withdraw a word.

    An UPDATE, so the trigger bumps the version and sync can tell an examiner
    to stop drawing it. A DELETE would leave the row absent from the delta,
    which is indistinguishable from "unchanged" -- the word would stay in
    every examiner's local database until they reinstalled.
    """
    row.deleted_at = at
    session.add(row)
    await session.flush()
    await session.refresh(row)
    return row


async def apply_changes(session: AsyncSession, row: Word, changes: dict[str, object]) -> Word:
    for field, value in changes.items():
        setattr(row, field, value)
    session.add(row)
    await session.flush()
    # Refreshed because `version` is set by the trigger: without this the
    # response carries the value from before the edit, and an examiner would
    # sync against a version that has already been superseded.
    await session.refresh(row)
    return row


async def get_many_by_spelling(session: AsyncSession, spellings: set[str]) -> dict[str, Word]:
    """Existing words for a batch of spellings, keyed by the lowercased word.

    One query rather than one per row. A 5,000-row import matching row by
    row would be 5,000 round trips -- a request that times out rather than
    one that is merely slow.

    Chunked because Postgres has a parameter limit per statement and a large
    import would sail past it. The chunk size is well under the 65,535 cap,
    which leaves room for the rest of the statement without arithmetic
    nobody will re-check.
    """
    found: dict[str, Word] = {}
    wanted = [s for s in spellings if s]
    chunk = 5_000

    for start in range(0, len(wanted), chunk):
        batch = wanted[start : start + chunk]
        rows = (
            await session.execute(
                select(Word).where(
                    func.lower(Word.word).in_(batch),
                    Word.deleted_at.is_(None),
                )
            )
        ).scalars()
        for row in rows:
            found[row.word.lower()] = row

    return found
