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
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

import structlog
from fastapi import status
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
from extraschool_api.models.word import Scope, Word
from extraschool_api.repositories import words as repo
from extraschool_api.services import audit
from extraschool_api.services import word_sheets as sheets
from extraschool_api.services.storage import word_audio_url
from extraschool_api.services.tasks import TaskQueue
from extraschool_api.services.word_audio import needs_audio
from extraschool_api.settings import Settings

log = structlog.get_logger()

#: A national word list is a few thousand words. The cap is here so that a
#: filter nobody narrowed cannot ask a 512 MiB instance to build a workbook
#: of everything the table will ever hold.
EXPORT_LIMIT = 20_000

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


def audio_url_for(row: Word, settings: Settings) -> str | None:
    """Where the portal can play this word's recording, if it has one.

    The same unsigned URL the examiner's sync hands the laptop, built by the
    same function, so the two cannot drift into pointing at different
    objects for the same word.

    This was a `signer` seam for most of its life, and returned None for
    every row because nothing ever passed one. Signing is gone -- a full
    word list cost 12,485 round trips to IAM -- and the recordings are
    served from a public bucket whose keys are unguessable without the word
    id. There is no longer anything to sign, so there is no longer a seam.

    None still has two meanings, and both are ordinary: this word has no
    recording, or GCS_WORDS_BUCKET is unset in this environment. The portal
    reads either as "speak it with the browser's voice".
    """
    if row.audio_key is None:
        return None
    return word_audio_url(settings, row.audio_key)


def _conflict(existing: Word) -> ProblemError:
    # The class is named because the same spelling may legitimately exist in
    # another one, and "already in the list" without it reads as a refusal
    # to add a word that is in fact addable.
    where = f"Class {existing.class_number}" if existing.class_number is not None else "no class"
    return ProblemError(
        status.HTTP_409_CONFLICT,
        ErrorCode.CONFLICT,
        f"{existing.word!r} is already in {where} at Level {existing.level}.",
    )


def _needs_meaning(level: int, meaning: str | None) -> None:
    """Level 2 shows the meaning after the first play; Level 1 never does."""
    if level == 2 and not (meaning or "").strip():
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            "A Level 2 word needs a meaning — it is shown to the student after the word plays.",
        )


def _needs_phonetic(level: int, scope: Any, phonetic: str | None) -> None:
    """The national first round shows a transcription and plays nothing.

    The same shape of rule as the meaning one above, and for the same
    reason: the word cannot be put to a child without it. There the meaning
    is read out after the audio; here there is no audio at all, and the
    transcription is the entire question. A row without one would reach the
    stage as a blank screen in front of a hall.

    Enforced in the service rather than only in the spreadsheet reader, so
    it holds for a word typed into the portal one at a time, for a PATCH
    that moves an existing word into that round, and for an import -- all
    three of which can create one.
    """
    if level == 1 and str(scope) == Scope.NATIONAL.value and not (phonetic or "").strip():
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            "A national Level 1 word needs a pronunciation — it is what the student reads, "
            "and nothing is played in that round.",
        )


async def list_words(
    session: AsyncSession,
    *,
    params: PageParams,
    q: str | None = None,
    level: int | None = None,
    class_number: int | None = None,
    scope: Any = None,
    updated_since: datetime | None = None,
) -> PageResult[Word]:
    stmt = repo.listing(
        q=q, level=level, class_number=class_number, scope=scope, updated_since=updated_since
    )
    return await paginate(session, stmt, params=params, sorting=SORTING)


async def list_words_by_page(
    session: AsyncSession,
    *,
    params: OffsetParams,
    q: str | None = None,
    level: int | None = None,
    class_number: int | None = None,
    scope: Any = None,
    updated_since: datetime | None = None,
) -> OffsetResult[Word]:
    """The same list, numbered.

    The portal's word table is an admin table with a `< 1 2 ... n >` pager
    (DESIGN.md 2.4), and that control cannot be driven by a cursor: it has to
    be able to ask for page 7 without having walked pages 1 to 6. Section 3.2
    permits offset paging for exactly this case, and `paginate_by_offset`
    refuses above its ceiling rather than letting it rot.

    The examiner syncs with cursors and is unaffected.
    """
    stmt = repo.listing(
        q=q, level=level, class_number=class_number, scope=scope, updated_since=updated_since
    )
    return await paginate_by_offset(session, stmt, params=params, sorting=SORTING)


async def get_word(session: AsyncSession, word_id: uuid.UUID) -> Word:
    row = await repo.get(session, word_id)
    if row is None:
        raise not_found("That word")
    return row


def _named(word: str, class_number: int | None) -> str:
    """How an audit line names a word: "NECESSARY (Class 6)"."""
    return word if class_number is None else f"{word} (Class {class_number})"


#: A meaning is a sentence; an audit line keeps enough of it to recognise.
_AUDIT_TEXT = 160


def _short(value: Any) -> Any:
    if isinstance(value, str) and len(value) > _AUDIT_TEXT:
        return value[: _AUDIT_TEXT - 1] + "…"
    return value


async def create_word(
    session: AsyncSession,
    *,
    queue: TaskQueue | None = None,
    word: str,
    meaning: str | None,
    level: int,
    scope: Any,
    phonetic: str | None = None,
    class_number: int | None = None,
) -> Word:
    _needs_meaning(level, meaning)
    _needs_phonetic(level, scope, phonetic)

    existing = await repo.find_by_spelling(session, word, class_number=class_number, scope=scope)
    if existing is not None:
        raise _conflict(existing)

    row = await repo.create(
        session,
        word=word,
        meaning=meaning,
        phonetic=phonetic,
        level=level,
        scope=scope,
        class_number=class_number,
    )
    audit.note(
        session,
        "word.added",
        evaluation_id=None,
        target=_named(row.word, row.class_number),
        level=row.level,
        scope=row.scope,
    )
    await session.commit()
    # After the commit, never before: a job for a word the database never
    # kept would be a recording nothing points at.
    await queue_audio(queue, [row.id])
    # Loaded again because the job may already have run. The inline queue
    # used in development runs a handler the moment it is enqueued, in
    # this very session, and that handler commits -- which expires `row`
    # and leaves the response builder reaching for attributes that need
    # another trip to the database. The word was saved and the caller got
    # a 500, which is the worst way to be told it worked.
    await session.refresh(row)
    return row


async def update_word(
    session: AsyncSession,
    word_id: uuid.UUID,
    changes: dict[str, Any],
    *,
    queue: TaskQueue | None = None,
) -> Word:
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
    if "phonetic" in changes and changes["phonetic"] is not None:
        changes["phonetic"] = changes["phonetic"].strip() or None

    level = changes.get("level", row.level)
    meaning = changes.get("meaning", row.meaning)
    _needs_meaning(level, meaning)
    # Checked against what the row will be once the change lands. An edit
    # that moves a state word into the national first round, or clears the
    # transcription of one already there, both arrive here.
    _needs_phonetic(
        level,
        changes.get("scope", row.scope),
        changes.get("phonetic", row.phonetic),
    )

    # A rename, or a move to another class, can collide. Checked against the
    # class the row will be in once the change lands, not the one it is in
    # now, or moving a word into a class that already has it would pass here
    # and fail on the index as a 500.
    # `scope` joins the list: moving a word between contests can now
    # collide too, with the copy already sitting in the contest it is moving
    # into.
    if "word" in changes or "class_number" in changes or "scope" in changes:
        clash = await repo.find_by_spelling(
            session,
            changes.get("word", row.word),
            class_number=changes.get("class_number", row.class_number),
            scope=changes.get("scope", row.scope),
            exclude_id=row.id,
        )
        if clash is not None:
            raise _conflict(clash)

    actual = {field: value for field, value in changes.items() if getattr(row, field) != value}
    if not actual:
        return row

    # Before the audio fields join `actual` below: those are bookkeeping, and
    # the line is about what the person edited.
    audit.note(
        session,
        "word.edited",
        evaluation_id=None,
        target=_named(row.word, row.class_number),
        changed={
            field: [_short(getattr(row, field)), _short(value)] for field, value in actual.items()
        },
    )

    # A corrected spelling makes the stored recording wrong, and a wrong
    # recording is worse than none: the examiner's Indian voice would say
    # yesterday's word while today's is on the screen. Clearing the key
    # stops sync offering it and puts the word back in the backfill's
    # queue, where it is spoken again. The object in storage is left to
    # age out -- it is named after the old text and nothing points at it.
    if "word" in actual:
        actual["audio_key"] = None
        actual["audio_hash"] = None

    # Read before the change lands, because `apply_changes` mutates the row
    # and the question is what this edit *did*, not where it ended up.
    spoke_before = needs_audio(row)

    updated = await repo.apply_changes(session, row, actual)
    await session.commit()

    # A rename, or an edit that gives a silent word a voice.
    #
    # The second half was missing. The national first round is read from a
    # transcription and has no recording by design, so moving one of those
    # words to Level 2 -- or into the state list -- is the first moment one
    # is wanted. Nothing queued it, and nothing else would have found it
    # either: the backfill runs on a bulk import or by hand, never on a
    # timer. The portal showed "audio pending" and it stayed that way.
    #
    # Asked as "did this edit change the answer", not "does it need audio
    # now": a word still waiting for its first recording needs audio the
    # whole time, and queueing on every edit would pay Google again for
    # each typo fixed while it waits.
    became_speakable = needs_audio(updated) and not spoke_before
    if "word" in actual or became_speakable:
        await queue_audio(queue, [updated.id])
        await session.refresh(updated)
    return updated


async def word_counts(
    session: AsyncSession,
    *,
    q: str | None = None,
    level: int | None = None,
    class_number: int | None = None,
    scope: Any = None,
    updated_since: datetime | None = None,
) -> dict[str, object]:
    """The totals above the table, for the filters the table is showing.

    A thin pass-through, and deliberately not computed in the browser from
    the page it has: the table is paginated, so the client holds 25 rows and
    could only ever count those.
    """
    return await repo.counts(
        session,
        q=q,
        level=level,
        class_number=class_number,
        scope=scope,
        updated_since=updated_since,
    )


async def list_all_for_export(
    session: AsyncSession,
    *,
    q: str | None = None,
    level: int | None = None,
    class_number: int | None = None,
    scope: Any = None,
    updated_since: datetime | None = None,
) -> list[Word]:
    """Every word matching the filters, in spreadsheet order.

    Not paginated, deliberately: an export of the first 25 words is not an
    export. It is capped instead, because the thing that must not happen is
    a 512 MiB instance trying to build a workbook of a million rows.

    Ordered by word rather than by version, because the file is for a person
    to read and edit, and the order they expect is alphabetical.
    """
    stmt = (
        repo.listing(
            q=q, level=level, class_number=class_number, scope=scope, updated_since=updated_since
        )
        .order_by(Word.word.asc(), Word.id.asc())
        .limit(EXPORT_LIMIT + 1)
    )
    rows = list((await session.execute(stmt)).scalars().all())
    if len(rows) > EXPORT_LIMIT:
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            f"That is more than {EXPORT_LIMIT:,} words. Narrow the filters and export in parts.",
        )
    return rows


async def delete_word(session: AsyncSession, word_id: uuid.UUID) -> Word:
    """Withdraw a word from the list.

    Soft, because a session that already asked it still refers to it. The row
    stays for `session_words` to point at and for sync to announce; it simply
    stops being drawn.
    """
    row = await get_word(session, word_id)
    withdrawn = await repo.soft_delete(session, row, datetime.now(UTC))
    audit.note(
        session,
        "word.withdrawn",
        evaluation_id=None,
        target=_named(withdrawn.word, withdrawn.class_number),
    )
    await session.commit()
    return withdrawn


# ------------------------------------------------------------- import (PT-048)


@dataclass(frozen=True)
class RowOutcome:
    """What happened to one spreadsheet row, and why.

    `row` is the line number Excel shows, because that is the number the
    person fixing the file is looking at. A report that says "17 rows failed"
    without saying which is a report nobody can act on.
    """

    row: int
    word: str
    action: Literal["added", "updated", "unchanged", "rejected"]
    reason: str | None = None


@dataclass(frozen=True)
class ImportReport:
    dry_run: bool
    added: int
    updated: int
    unchanged: int
    rejected: int
    #: Every row, in file order. The caller decides how many to show.
    rows: list[RowOutcome]

    @property
    def accepted(self) -> int:
        return self.added + self.updated + self.unchanged


def _changes_for(row: sheets.ParsedRow, existing: Word) -> dict[str, Any]:
    """Only the fields that actually differ.

    An import that re-saves an unchanged word would bump its `version` --
    the trigger fires on every UPDATE -- and tell every examiner in the
    country to re-download a word list that did not change. Re-importing the
    same file twice has to be free, because somebody will.
    """
    wanted: dict[str, Any] = {
        "word": row.word,
        "meaning": row.meaning,
        "phonetic": row.phonetic,
        "level": row.level,
        "class_number": row.class_number,
        "scope": row.scope,
    }
    return {field: value for field, value in wanted.items() if getattr(existing, field) != value}


async def import_words(
    session: AsyncSession,
    data: bytes,
    *,
    dry_run: bool = False,
    queue: TaskQueue | None = None,
    filename: str | None = None,
) -> ImportReport:
    """Apply a spreadsheet to the word list.

    Matching is by spelling, **class and contest**, case-insensitively,
    against words that are not withdrawn -- the same rule
    `uq_words_word_active` enforces.
    A row whose word is already in that class is an edit; anything else is
    an addition. Matching on the spelling alone made importing the Class 2
    handbook rewrite the fifty words it shares with Class 1 instead of
    adding them. There is
    no way to withdraw a word by leaving it out of the file, deliberately:
    an import that deletes by omission turns a partial spreadsheet into a
    catastrophe, and somebody will one day import a file containing only the
    twelve words they just wrote.

    `dry_run` runs every step except the commit, so the preview is produced
    by the code that does the work rather than by a second implementation of
    the same rules that can disagree with it.
    """
    parsed = sheets.parse(data)

    # One query rather than one per row. A 5,000-row import would otherwise
    # be 5,000 round trips, which is a request that times out rather than a
    # slow one.
    spellings = {row.word.lower() for row in parsed.valid}
    existing = await repo.get_many_by_spelling(session, spellings)

    outcomes: list[RowOutcome] = []
    # The words whose sound changed, so the Indian voice can be made for
    # them once the import has actually committed.
    spoke: list[uuid.UUID] = []
    counts = {"added": 0, "updated": 0, "unchanged": 0, "rejected": 0}
    # Within-file duplicates are the common real failure: two people added
    # the same word to different parts of the sheet. The first wins and the
    # second is named, rather than the pair silently becoming one row.
    seen: dict[tuple[str, int | None, str], int] = {}

    for row in parsed.rows:
        if not row.ok:
            outcomes.append(
                RowOutcome(row=row.number, word=row.word, action="rejected", reason=row.error)
            )
            counts["rejected"] += 1
            continue

        # The same triple the index is unique on, so a file may carry one
        # word for several classes *and for both contests*, and only a true
        # repeat is rejected. Without the scope, a sheet holding ELEPHANT as
        # a state word and again as a national phonetic entry -- which the
        # real set does -- would have had its second row rejected as a
        # duplicate of its first.
        key = (row.word.lower(), row.class_number, row.scope or "")
        if key in seen:
            outcomes.append(
                RowOutcome(
                    row=row.number,
                    word=row.word,
                    action="rejected",
                    reason=f"Already in this file at row {seen[key]}.",
                )
            )
            counts["rejected"] += 1
            continue
        seen[key] = row.number

        match = existing.get(key)
        if match is None:
            if not dry_run:
                made = await repo.create(
                    session,
                    word=row.word,
                    meaning=row.meaning,
                    phonetic=row.phonetic,
                    level=row.level or 1,
                    class_number=row.class_number,
                    scope=Scope(row.scope),
                )
                spoke.append(made.id)
            outcomes.append(RowOutcome(row=row.number, word=row.word, action="added"))
            counts["added"] += 1
            continue

        changes = _changes_for(row, match)
        if not changes:
            outcomes.append(RowOutcome(row=row.number, word=row.word, action="unchanged"))
            counts["unchanged"] += 1
            continue

        if not dry_run:
            await repo.apply_changes(session, match, changes)
            # Nothing is queued for an update here, and that is not an
            # oversight. A row is matched on (word, class, scope), so a
            # spreadsheet cannot rename a word: a different spelling is a
            # different key and arrives as an addition, with the old word
            # left alone. The only change of `word` this branch can see is
            # one of letter case, which no voice says differently.
        outcomes.append(RowOutcome(row=row.number, word=row.word, action="updated"))
        counts["updated"] += 1

    if dry_run:
        # Nothing was written, but a flush may have happened inside the
        # session anyway on a mixed run; rolling back makes "preview" mean
        # what it says whatever the layers above did.
        await session.rollback()
    else:
        # One line for the file, not one per word: an import is one decision
        # by one person, and the per-row outcomes are in the report they saw.
        audit.note(
            session,
            "words.imported",
            evaluation_id=None,
            target=filename or "Spreadsheet",
            added=counts["added"],
            updated=counts["updated"],
            unchanged=counts["unchanged"],
            rejected=counts["rejected"],
        )
        await session.commit()
        await queue_audio(queue, spoke)

    return ImportReport(
        dry_run=dry_run,
        added=counts["added"],
        updated=counts["updated"],
        unchanged=counts["unchanged"],
        rejected=counts["rejected"],
        rows=outcomes,
    )


#: Above this many words, one backfill job is queued instead of one job
#: each. Chosen so an ordinary day's editing stays precise while a
#: spreadsheet import cannot stall on the queue.
BULK = 20


async def queue_audio(queue: TaskQueue | None, word_ids: Sequence[uuid.UUID]) -> None:
    """Have the Indian voice spoken for words that were added or changed.

    Was a named no-op until 2026-11-23, waiting on a handler to exist.
    `generate_word_audio` is registered now, so this does what its name
    always said.

    **Changed, not only added.** Editing a word's spelling changes how it
    is pronounced, and the stored recording would otherwise go on saying
    the old one. `update_word` clears the key as well, so the word is
    silent in the Indian voice rather than wrong while this runs -- the
    examiner hears it in British and the stage says so.

    **A failure here does not fail the write.** The word is saved either
    way; what is lost is the recording, and a word without one is spoken in
    the other voice rather than not at all. Losing an edit because a queue
    was briefly unreachable would be the worse trade.
    """
    if not word_ids or queue is None:
        return

    try:
        if len(word_ids) > BULK:
            # One job, not thousands. Each enqueue is its own Cloud Tasks
            # call, so a spreadsheet of three thousand words would make
            # three thousand of them *inside the upload request* -- which
            # is a timeout, not a slow import. The backfill finds exactly
            # these words, because a word with no recording is what it
            # looks for, and works through them a page at a time.
            await queue.enqueue("backfill_word_audio", {}, key="word-audio-backfill")
            log.info("word_audio_bulk", words=len(word_ids))
            return

        for word_id in word_ids:
            # A fresh key every time, and that is the whole point.
            #
            # The key is what a *redelivery* is recognised by: Cloud Tasks
            # retries carry the same one, `_claim` sees the run succeeded
            # and does not repeat it. It was never meant to recognise a
            # later, different edit, and when it was built from the row
            # alone it did exactly that -- a renamed word was refused as
            # work already done and kept its cleared key for ever.
            #
            # Deriving it from the spelling instead only shrank the hole:
            # a word renamed away and back matched the key that had
            # succeeded the first time. Nothing drawn from the word can be
            # unique per change, so nothing is. The word id stays in front
            # so a log line still says which word it belongs to.
            #
            # Two jobs for one word costs nothing: `generate_for_word`
            # compares the stored key with the one today's text would have
            # and returns without calling Google when they match.
            await queue.enqueue(
                "generate_word_audio",
                {"word_id": str(word_id)},
                key=f"word-audio-{word_id}-{uuid.uuid4().hex[:12]}",
            )
    except Exception:
        log.warning("word_audio_queue_failed", words=len(word_ids))
