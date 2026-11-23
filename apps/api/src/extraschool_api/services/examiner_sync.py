"""Word delta sync and session upload for the desktop app (PT-042).

`apps/examiner/src/main/api/sync-contract.ts` is the specification and
`apps/examiner/scripts/fake-portal.mjs` is an executable copy of it. This is
the third implementation of the same contract, and the only one reading the
real word list.

**The delta is driven by `words.version`,** a bigint a Postgres trigger
advances on every insert and update (PT-038). That is what makes `since`
work at all: a withdrawal is an UPDATE, so a soft-deleted word carries a new
version and the delta can *announce* the deletion rather than leaving a row
silently absent from a list the laptop already holds.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from extraschool_api.models.exam_session import ExamSession, ExamSessionWord
from extraschool_api.models.word import Word

log = structlog.get_logger(__name__)

#: The contract's cap. The client pages until `has_more` is false.
MAX_SYNC_LIMIT = 500

#: How many recordings one page may carry.
#:
#: A page costs what it signs, not what it counts. Five hundred plain words
#: answer in 30ms; five hundred carrying recordings took fifty seconds,
#: because each URL is signed by a round trip to IAM and this project holds
#: no private key (ADR 0004). The laptop gives up at twenty seconds and
#: tells the examiner "no connection".
#:
#: Signing them in parallel helped less than arithmetic suggests -- sixteen
#: at a time gave about three times the throughput, not sixteen, the rest
#: lost to TLS setup on a small container and to IAM itself. So the page is
#: cut instead. Fifty signs in a few seconds with room to spare, and a word
#: list that is mostly text still travels five hundred at a time.
AUDIO_PER_PAGE = 50


@dataclass(slots=True)
class Delta:
    words: list[Word]
    deleted: list[uuid.UUID]
    server_version: int
    has_more: bool


async def delta(
    db: AsyncSession, *, since: int, limit: int, audio_cap: int | None = AUDIO_PER_PAGE
) -> Delta:
    """Everything that changed after `since`, oldest change first.

    Soft-deleted rows are included and split out by the caller: the laptop
    needs to be told a word was withdrawn, and `deleted_at` is the only
    thing that distinguishes "withdrawn" from "edited".

    `audio_cap` is None where recordings are served from the public bucket.
    Nothing is signed there, so a page carrying five hundred recordings
    costs no more than one carrying none, and cutting it short would turn a
    25-page sync back into a 250-page one for no reason at all.
    """
    limit = max(1, min(limit, MAX_SYNC_LIMIT))

    # limit + 1 so `has_more` is answered by the same query. A separate
    # COUNT over the tail would be a second scan of the same index and could
    # disagree with this one under concurrent edits.
    rows = (
        (
            await db.execute(
                select(Word).where(Word.version > since).order_by(Word.version).limit(limit + 1)
            )
        )
        .scalars()
        .all()
    )

    has_more = len(rows) > limit
    page = list(rows[:limit])

    # Cut the page short when it carries more recordings than one request
    # should sign. `limit` is the caller's maximum, not a promise, and
    # returning fewer with `has_more` set is what the contract already
    # describes and the client already does -- it simply asks again.
    if audio_cap is not None:
        carried = 0
        for index, row in enumerate(page):
            if row.audio_key is None or row.deleted_at is not None:
                continue
            carried += 1
            # `index + 1 < len(page)` so a page whose last row happens to hit
            # the cap is not declared to have a successor it does not have.
            if carried >= audio_cap and index + 1 < len(page):
                page = page[: index + 1]
                has_more = True
                break

    return Delta(
        words=[w for w in page if w.deleted_at is None],
        deleted=[w.id for w in page if w.deleted_at is not None],
        # The highest version in THIS page, not the table's maximum. A client
        # that stored the maximum would skip every page after the first.
        server_version=page[-1].version if page else since,
        has_more=has_more,
    )


@dataclass(slots=True)
class Status:
    has_updates: bool
    pending: int
    server_version: int


async def status(db: AsyncSession, *, since: int) -> Status:
    """The 60-second poll. Two aggregates, no rows.

    Every examiner's laptop runs this all day, so it must stay something the
    `ix_words_version` index can answer without touching the table.
    """
    pending = (
        await db.execute(select(func.count()).select_from(Word).where(Word.version > since))
    ).scalar_one()
    newest = (await db.execute(select(func.max(Word.version)))).scalar_one() or 0

    return Status(has_updates=pending > 0, pending=pending, server_version=newest)


@dataclass(slots=True)
class UploadedWord:
    seq: int
    word_id: uuid.UUID | None
    word: str
    level: int
    plays: int
    asked_at: datetime


@dataclass(slots=True)
class UploadResult:
    session: ExamSession
    created: bool


async def upload_session(
    db: AsyncSession,
    *,
    session_id: uuid.UUID,
    examiner_id: uuid.UUID,
    device_id: str,
    scope: str,
    started_level: int,
    started_at: datetime,
    ended_at: datetime,
    words: list[UploadedWord],
) -> UploadResult:
    """Record a finished session. Idempotent on the id the laptop chose.

    A retry after a timeout must update the row rather than record the same
    child twice, which is the whole of PT-042's idempotency requirement. The
    words are replaced wholesale rather than merged: the laptop is the only
    author of a session, so its second telling is the truth, and a merge
    would have to reason about a seq that moved.
    """
    existing = (
        await db.execute(
            select(ExamSession)
            .where(ExamSession.id == session_id)
            .options(selectinload(ExamSession.words))
        )
    ).scalar_one_or_none()

    created = existing is None
    session = existing or ExamSession(id=session_id)

    session.examiner_id = examiner_id
    session.device_id = device_id
    session.scope = scope
    session.started_level = started_level
    session.started_at = started_at
    session.ended_at = ended_at

    db.add(session)

    # Clear and flush BEFORE adding the replacements. delete-orphan alone is
    # not enough: SQLAlchemy orders the INSERTs before the DELETEs in a
    # single flush, so a retry re-inserting seq 0 collides with the seq 0
    # still on disk and the upload 500s on
    # `uq_exam_session_words_seq`. That is the retry path -- the one case
    # this endpoint exists to make safe -- so the extra round trip is the
    # point rather than an inefficiency.
    if not created:
        session.words.clear()
        await db.flush()

    session.words = [
        ExamSessionWord(
            seq=w.seq,
            word_id=w.word_id,
            word=w.word,
            level=w.level,
            plays=w.plays,
            asked_at=w.asked_at,
        )
        for w in words
    ]

    await db.flush()
    await db.commit()

    log.info(
        "examiner_session_uploaded",
        session_id=str(session_id),
        words=len(words),
        created=created,
    )
    return UploadResult(session=session, created=created)
