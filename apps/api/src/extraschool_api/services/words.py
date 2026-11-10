"""Word list use cases (PT-038).

The service owns the transaction and the rules; the repository owns the SQL
and the router owns the HTTP. The rules worth naming:

* A Level 2 word needs a meaning. Level 2 reveals it after the first play
  (DESIGN.md 4.5), so a Level 2 word without one is a word the examiner
  cannot run -- and the place to find that out is here, not in a school hall.

* Duplicates are refused with the existing word named. The unique index is
  the real guard, because two requests can pass the check at the same
  instant; this exists so the normal case gets a message somebody can act on
  instead of a 500.

* Nothing here touches `version`. A trigger sets it on every write, which is
  what keeps the sync contract true for PT-048's bulk import as well.

Authorisation is deliberately absent. SH-014 builds `require_role`, and until
it lands every authenticated user can edit the word list. The endpoints are
marked; see routers/words.py.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.api.pagination import PageParams, PageResult, Sorting, paginate
from extraschool_api.models.word import Word
from extraschool_api.repositories import words as repo

#: The columns a client may sort by. A whitelist, not getattr: see
#: api/pagination.py. `version` is here because it is how a human checks what
#: sync will deliver next, which is otherwise guesswork.
SORTING = Sorting(
    {
        "word": Word.word,
        "level": Word.level,
        "created_at": Word.created_at,
        "updated_at": Word.updated_at,
        "version": Word.version,
    },
    tiebreaker=Word.id,
    default="word",
)


#: Turns a GCS object key into a time-limited URL. SH-017 builds the real
#: one; it is a parameter rather than an import so that this module does not
#: depend on a service that does not exist yet.
Signer = Callable[[str], str]


def audio_url_for(row: Word, *, signer: Signer | None = None) -> str | None:
    """A signed URL to the cached MP3, if there is one and we can sign it.

    Returns None today, for every row, by both paths: PT-039 has not
    generated any audio so `audio_key` is always null, and SH-017 has not
    built the presigned-URL service so there is no signer to pass.

    Written as a seam rather than left out because the field is part of the
    response contract that the generated TypeScript client (SH-018) and the
    examiner's sync (PT-042) are both written against. Adding it later is a
    client regeneration and a desktop release; adding it now is a null.
    """
    if row.audio_key is None or signer is None:
        return None
    return signer(row.audio_key)


def _conflict(existing: Word) -> ProblemError:
    return ProblemError(
        status.HTTP_409_CONFLICT,
        ErrorCode.CONFLICT,
        f"{existing.word!r} is already in the list at Level {existing.level}.",
    )


def _needs_meaning(level: int, meaning: str | None) -> None:
    """Level 2 shows the meaning after the first play; Level 1 never does."""
    if level == 2 and not (meaning or "").strip():
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            "A Level 2 word needs a meaning — it is shown to the student after the word plays.",
        )


async def list_words(
    session: AsyncSession,
    *,
    params: PageParams,
    q: str | None = None,
    level: int | None = None,
    scope: Any = None,
    updated_since: datetime | None = None,
) -> PageResult[Word]:
    stmt = repo.listing(q=q, level=level, scope=scope, updated_since=updated_since)
    return await paginate(session, stmt, params=params, sorting=SORTING)


async def get_word(session: AsyncSession, word_id: uuid.UUID) -> Word:
    row = await repo.get(session, word_id)
    if row is None:
        raise not_found("That word")
    return row


async def create_word(
    session: AsyncSession, *, word: str, meaning: str | None, level: int, scope: Any
) -> Word:
    _needs_meaning(level, meaning)

    existing = await repo.find_by_spelling(session, word)
    if existing is not None:
        raise _conflict(existing)

    row = await repo.create(session, word=word, meaning=meaning, level=level, scope=scope)
    await session.commit()
    return row


async def update_word(session: AsyncSession, word_id: uuid.UUID, changes: dict[str, Any]) -> Word:
    """Apply a PATCH.

    An edit that changes nothing returns without writing. That is not an
    optimisation: the trigger bumps `version` on every UPDATE, so a no-op
    save would tell every examiner in the country to re-download a word that
    did not change.
    """
    row = await get_word(session, word_id)

    if "word" in changes and changes["word"] is not None:
        changes["word"] = repo.normalise(changes["word"])
    if "meaning" in changes and changes["meaning"] is not None:
        changes["meaning"] = changes["meaning"].strip() or None

    level = changes.get("level", row.level)
    meaning = changes.get("meaning", row.meaning)
    _needs_meaning(level, meaning)

    if "word" in changes:
        clash = await repo.find_by_spelling(session, changes["word"], exclude_id=row.id)
        if clash is not None:
            raise _conflict(clash)

    actual = {field: value for field, value in changes.items() if getattr(row, field) != value}
    if not actual:
        return row

    updated = await repo.apply_changes(session, row, actual)
    await session.commit()
    return updated


async def delete_word(session: AsyncSession, word_id: uuid.UUID) -> Word:
    """Withdraw a word from the list.

    Soft, because a session that already asked it still refers to it. The row
    stays for `session_words` to point at and for sync to announce; it simply
    stops being drawn.
    """
    row = await get_word(session, word_id)
    withdrawn = await repo.soft_delete(session, row, datetime.now(UTC))
    await session.commit()
    return withdrawn
