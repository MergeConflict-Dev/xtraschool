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
from typing import Any

from sqlalchemy import Select, distinct, func, select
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
    session: AsyncSession,
    word: str,
    *,
    class_number: int | None = None,
    scope: Any = None,
    exclude_id: uuid.UUID | None = None,
) -> Word | None:
    """The row that `uq_words_word_active` would collide with.

    Checked in the service so a duplicate is a 409 naming the existing word
    rather than an IntegrityError surfacing as a 500. The constraint stays
    the real guard -- two requests can pass this check at the same instant --
    but the common case gets a message somebody can act on.

    Scoped to one class *and one contest*, because the index is. The same
    spelling in Class 1 and Class 2 is two legitimate rows with their own
    meanings, and a check that ignored the class would refuse the second
    book's copy. The same holds for the contests: ELEPHANT is a Class 1
    state word in the audio round and may also be a Class 1 national word
    in the phonetic round.

    This has to match `uq_words_word_active` exactly. Narrower than the
    index and the service refuses a row the database would have taken,
    which reads to the person importing as "duplicate" for a word that is
    not in the list. Wider and the index catches it instead, as a 500.
    """
    stmt = select(Word).where(
        Word.word.ilike(normalise(word)),
        Word.deleted_at.is_(None),
    )
    # `== None` would be `IS NULL` to SQLAlchemy but reads as a bug, and
    # `is_()` is the form that says so out loud.
    stmt = stmt.where(
        Word.class_number.is_(None) if class_number is None else Word.class_number == class_number
    )
    if scope is not None:
        stmt = stmt.where(Word.scope == scope)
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
        # The word alone, not the meaning. Searching both made the box
        # unusable on the one screen it matters on: typing a word returned
        # every other word whose definition happened to mention it, so
        # "atlas" buried the actual entry under every meaning containing
        # the string. Nobody looks up a word by its definition here; they
        # are checking whether a word is in the list.
        #
        # This is the portal's list query only. The examiner app never
        # reaches it -- its sync is a version delta in
        # services/examiner_sync.py, and its local search is its own.
        search(q, Word.word),
        in_any(Word.level, [level] if level is not None else None),
        # Exact, unlike scope: a class 4 contest draws class 4 words and
        # nothing else. A word with no class matches no filter and is never
        # drawn, which is what makes an unassigned word visible.
        in_any(Word.class_number, [class_number] if class_number is not None else None),
        in_any(Word.scope, [s.value for s in POOL_FOR[scope]] if scope is not None else None),
        between(Word.updated_at, updated_since),
    )
    return stmt.where(*clauses) if clauses else stmt


async def counts(
    session: AsyncSession,
    *,
    q: str | None = None,
    level: int | None = None,
    class_number: int | None = None,
    scope: Scope | None = None,
    updated_since: datetime | None = None,
) -> dict[str, object]:
    """How many words match, split by level, and how many classes they span.

    Built on `listing`, so the numbers are the same filter the table is
    showing -- the one way these could mislead is by being counted a
    different way from the rows underneath them.

    One statement with FILTER clauses rather than four round trips: a count
    per card would scan the table four times for numbers that must agree
    with each other, and could disagree if a word were edited between them.

    `count(distinct class_number)` ignores NULLs, which is what is wanted:
    a word with no class is not a thirteenth class, it is a word nobody has
    classified yet. It still counts in `total`, where it is visible.
    """
    inner = listing(
        q=q,
        level=level,
        class_number=class_number,
        scope=scope,
        updated_since=updated_since,
    ).subquery()

    stmt = select(
        func.count().label("total"),
        func.count().filter(inner.c.level == 1).label("level_1"),
        func.count().filter(inner.c.level == 2).label("level_2"),
        func.count(distinct(inner.c.class_number)).label("classes"),
    ).select_from(inner)

    row = (await session.execute(stmt)).one()

    # The classes themselves, not only how many. The filter bar builds its
    # Class buttons from this, so a portal holding Class 1 and Class 2 shows
    # two buttons rather than twelve, eleven of which find nothing.
    present = (
        await session.execute(
            select(inner.c.class_number)
            .where(inner.c.class_number.is_not(None))
            .distinct()
            .order_by(inner.c.class_number)
        )
    ).scalars()

    return {
        "total": row.total,
        "level_1": row.level_1,
        "level_2": row.level_2,
        "classes": row.classes,
        "class_numbers": list(present),
    }


async def create(
    session: AsyncSession,
    *,
    word: str,
    meaning: str | None,
    level: int,
    scope: Scope,
    phonetic: str | None = None,
    class_number: int | None = None,
) -> Word:
    row = Word(
        word=normalise(word),
        meaning=meaning.strip() if meaning else None,
        phonetic=phonetic.strip() if phonetic else None,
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


async def get_many_by_spelling(
    session: AsyncSession, spellings: set[str]
) -> dict[tuple[str, int | None, str], Word]:
    """Existing words for a batch, keyed by (spelling, class, scope).

    Keyed on the triple because that is what `uq_words_word_active` is
    unique on. Keying on the spelling alone made an import of the Class 2
    book match the Class 1 rows and quietly rewrite them; leaving the scope
    out had the same shape of fault waiting in the phonetic set, which
    overlaps the existing list by design. ELEPHANT is a Class 1 state word
    in the audio round and a Class 1 national word in the reading round,
    and a key without the scope would have made the second one an edit of
    the first -- replacing a word in the state list with a transcription
    nobody there can use.

    The query still asks only about spellings, so it returns a word in every
    class that has it. That is wanted: one round trip, and a lookup for the
    wrong class simply misses.

    One query rather than one per row. A 5,000-row import matching row by
    row would be 5,000 round trips -- a request that times out rather than
    one that is merely slow.

    Chunked because Postgres has a parameter limit per statement and a large
    import would sail past it. The chunk size is well under the 65,535 cap,
    which leaves room for the rest of the statement without arithmetic
    nobody will re-check.
    """
    found: dict[tuple[str, int | None, str], Word] = {}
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
            found[(row.word.lower(), row.class_number, row.scope)] = row

    return found
