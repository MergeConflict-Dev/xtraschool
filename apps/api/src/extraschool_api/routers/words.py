"""The Spell Bee word list (PT-038).

`GET /words` (q, level, scope, sort, cursor, updated_since), `POST /words`,
`PATCH /words/{id}`, `DELETE /words/{id}` (soft) — DEVELOPMENT.md section
3.7. Excel import and export are PT-048; the audio these rows point at is
PT-039; the examiner's delta sync is PT-042 and reads `version`, not this
list.

**Every endpoint here is authenticated and none is authorised.** SH-014
builds `require_role`, and the privilege matrix (section 3.3) says an
Examiner may only *read* words. Until that lands, any signed-in user can edit
the list. The write endpoints are marked below so the change is three
decorators and not an audit. This is a known gap, not an oversight: SH-014 is
a separate task and inventing half a role system here would be the thing
nobody later trusts enough to remove.

Writes are audited (SH-015): adding, editing and withdrawing a word, and
each import as one line, all in the platform's log -- who withdrew a word
three days before a contest is a question somebody will ask.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Query, Request, Response, UploadFile, status
from pydantic import BaseModel, ConfigDict, Field

from extraschool_api.api.deps import Principal, TaskQueueDep, require
from extraschool_api.api.envelope import Envelope, Page, envelope
from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.api.pagination import (
    DEFAULT_PAGE_SIZE,
    MAX_LIMIT,
    OffsetParams,
    PageParamsDep,
)
from extraschool_api.api.uploads import read_upload
from extraschool_api.db import SessionDep, SettingsDep
from extraschool_api.models.word import (
    MAX_CLASS,
    MAX_MEANING_LENGTH,
    MAX_PHONETIC_LENGTH,
    MAX_WORD_LENGTH,
    MIN_CLASS,
    Scope,
    Word,
)
from extraschool_api.security.permissions import Permission
from extraschool_api.services import word_audio
from extraschool_api.services import word_sheets as sheets
from extraschool_api.services import words as service
from extraschool_api.settings import Settings

router = APIRouter(prefix="/words", tags=["spellbee"])


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class WordOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    word: str
    meaning: str | None
    #: Shown instead of the audio in the national contest's first round.
    #: Null for every other word, which is most of them.
    phonetic: str | None = None
    level: int
    #: The school class this word is for. Null for words added before
    #: classes existed; those are never drawn into a session.
    class_number: int | None = None
    scope: Scope
    #: Monotonic, from a database sequence. The examiner app syncs with
    #: `?since=<version>`; a human reads it to see what sync will deliver.
    version: int
    has_audio: bool
    #: Where the portal plays this word from, or null when there is no
    #: recording -- or when this environment serves none, which is what an
    #: unset GCS_WORDS_BUCKET means. Either way the portal falls back to the
    #: browser's own voice rather than going silent.
    audio_url: str | None = None
    #: SHA-256 of the MP3, for the desktop app to verify its download
    #: against. A half-written file plays as silence in front of a room.
    audio_hash: str | None = None
    created_at: datetime
    updated_at: datetime

    @classmethod
    def of(cls, row: Word, settings: Settings) -> WordOut:
        out = cls.model_validate(row)
        return out.model_copy(update={"audio_url": service.audio_url_for(row, settings)})


class WordIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    word: str = Field(min_length=1, max_length=MAX_WORD_LENGTH)
    meaning: str | None = Field(default=None, max_length=MAX_MEANING_LENGTH)
    phonetic: str | None = Field(default=None, max_length=MAX_PHONETIC_LENGTH)
    level: int = Field(ge=1, le=2)
    #: Optional so the existing list and its importer keep working. A word
    #: without one is never drawn, which the portal shows rather than hides.
    class_number: int | None = Field(default=None, ge=MIN_CLASS, le=MAX_CLASS)
    #: Level 1 is the common case and every Level 1 word is a state word, so
    #: this is the default that needs changing least often. A Level 2 word
    #: created through the API without a scope gets state as well, which the
    #: portal's form makes explicit rather than relying on.
    scope: Scope = Scope.STATE


class WordPatch(BaseModel):
    """Every field optional, and `None` means "clear it" only for `meaning`.

    `extra="forbid"` so a misspelled field name is a 422 rather than a silent
    no-op save — which, because the trigger bumps `version` on any UPDATE,
    would also tell every examiner to re-download a word that did not change.
    """

    model_config = ConfigDict(extra="forbid")

    word: str | None = Field(default=None, min_length=1, max_length=MAX_WORD_LENGTH)
    meaning: str | None = Field(default=None, max_length=MAX_MEANING_LENGTH)
    phonetic: str | None = Field(default=None, max_length=MAX_PHONETIC_LENGTH)
    level: int | None = Field(default=None, ge=1, le=2)
    class_number: int | None = Field(default=None, ge=MIN_CLASS, le=MAX_CLASS)
    scope: Scope | None = None


@router.get("", summary="List words", response_model=Page[WordOut])
async def list_words(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_READ))],
    settings: SettingsDep,
    params: PageParamsDep,
    q: Annotated[
        str | None,
        Query(max_length=100, description="Substring of the word or its meaning."),
    ] = None,
    level: Annotated[int | None, Query(ge=1, le=2)] = None,
    class_number: Annotated[int | None, Query(ge=MIN_CLASS, le=MAX_CLASS)] = None,
    scope: Annotated[
        Scope | None,
        Query(description=("Words an examiner running this contest would draw.")),
    ] = None,
    updated_since: Annotated[
        datetime | None,
        Query(description="Only words edited at or after this time."),
    ] = None,
    page: Annotated[
        int | None,
        Query(
            ge=1,
            description=(
                "Numbered pages instead of a cursor, for the portal's word "
                "table. Allowed for admin tables up to OFFSET_ROW_CEILING "
                "rows; above that it is a 422. Ignores ?cursor=."
            ),
        ),
    ] = None,
    page_size: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_PAGE_SIZE,
) -> Page[WordOut]:
    """Cursor-paged by default; numbered when `page` is given.

    The examiner syncs with cursors, which is the right algorithm for walking
    a whole list that is being written to. The portal's table needs to jump
    to page 7, which a cursor cannot express, so it asks for numbers instead.
    `page` wins over `cursor` rather than erroring, because the two cannot
    both be honoured and a client that sent both has already decided.
    """
    if page is not None:
        numbered = await service.list_words_by_page(
            session,
            params=OffsetParams(page=page, page_size=page_size, sort=params.sort),
            q=q,
            level=level,
            class_number=class_number,
            scope=scope,
            updated_since=updated_since,
        )
        meta = numbered.meta.model_copy(update={"request_id": _rid(request)})
        return Page[WordOut](data=[WordOut.of(row, settings) for row in numbered.rows], meta=meta)

    result = await service.list_words(
        session,
        params=params,
        q=q,
        level=level,
        class_number=class_number,
        scope=scope,
        updated_since=updated_since,
    )
    meta = result.meta.model_copy(update={"request_id": _rid(request)})
    return Page[WordOut](data=[WordOut.of(row, settings) for row in result.rows], meta=meta)


# --- Excel (PT-048). The word list is maintained in a spreadsheet by the
# people who own it; these three endpoints are that workflow, not a bulk-edit
# convenience bolted onto a web form.

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class RowOutcomeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    #: The line number Excel shows, header included.
    row: int
    word: str
    action: Literal["added", "updated", "unchanged", "rejected"]
    reason: str | None = None


class ImportReportOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    dry_run: bool
    added: int
    updated: int
    unchanged: int
    rejected: int
    rows: list[RowOutcomeOut]


class WordCountsOut(BaseModel):
    """What the cards above the word table show."""

    #: Every word matching the filters, including any with no class.
    total: int
    level_1: int
    level_2: int
    #: Distinct classes among the matching words. Words with no class are
    #: counted in `total` but are not a class of their own.
    classes: int
    #: Which classes those are, ascending. The filter bar builds its Class
    #: buttons from this rather than from 1..12, most of which hold nothing.
    class_numbers: list[int] = []


@router.get(
    "/stats", summary="Counts for the current filters", response_model=Envelope[WordCountsOut]
)
async def word_stats(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_READ))],
    q: Annotated[str | None, Query(max_length=100)] = None,
    level: Annotated[int | None, Query(ge=1, le=2)] = None,
    class_number: Annotated[int | None, Query(ge=MIN_CLASS, le=MAX_CLASS)] = None,
    scope: Annotated[Scope | None, Query()] = None,
    updated_since: Annotated[datetime | None, Query()] = None,
) -> Envelope[WordCountsOut]:
    """The same filters the list takes, answered as four numbers.

    Separate from the list rather than folded into its `meta`, because the
    list is paginated and these are not: they describe the whole match, and
    a page of 25 cannot be asked how many classes the filter spans.

    Declared before /{word_id}: FastAPI matches in declaration order, and a
    route added after it is shadowed by the UUID path -- which fails as a
    422 about an invalid UUID rather than anything that points at the cause.
    """
    counts = await service.word_counts(
        session,
        q=q,
        level=level,
        class_number=class_number,
        scope=scope,
        updated_since=updated_since,
    )
    return envelope(WordCountsOut(**counts), _rid(request))


class AudioProgressOut(BaseModel):
    """Whether every word that is ever spoken aloud has its recording yet.

    Unfiltered, unlike the counts above the table, and that is the point:
    the question it answers is "is the list ready to run a contest on",
    and an answer narrowed to the filter would say yes while another
    class was still being generated.
    """

    #: How many of them have a stored recording.
    spoken: int
    #: Words that are ever spoken aloud. The national first round is read
    #: from a transcription and never played, so it is not counted here.
    speakable: int
    #: `speakable - spoken`, served rather than subtracted in the browser
    #: so the three numbers cannot disagree.
    pending: int
    #: Words that are never played, and so are neither waiting nor
    #: missing. The portal shows this beside the word count, which is
    #: larger: without it, a list of 600 reporting "480 of 480" reads as
    #: 120 words gone astray.
    never_played: int
    done: bool


@router.get(
    "/audio",
    summary="How much of the list has been spoken",
    response_model=Envelope[AudioProgressOut],
)
async def audio_progress(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_READ))],
) -> Envelope[AudioProgressOut]:
    """Two numbers, polled by the portal while generation is in flight.

    Deliberately cheap. This is the one endpoint here that something asks
    again every few seconds, so it is a single aggregate over an indexed
    predicate and it does not reuse `/stats`, whose second query lists the
    distinct classes for the filter bar -- work nobody polling for
    progress has any use for.

    Declared before /{word_id} for the reason /stats spells out: FastAPI
    matches in declaration order, and after it this would be shadowed by
    the UUID path and fail as a 422 about an invalid UUID.
    """
    progress = await word_audio.audio_progress(session)
    return envelope(
        AudioProgressOut(
            spoken=progress.spoken,
            speakable=progress.speakable,
            pending=progress.pending,
            never_played=progress.never_played,
            done=progress.done,
        ),
        _rid(request),
    )


@router.get("/template", summary="Download an import template")
async def word_template(
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_WRITE))],
) -> Response:
    """An empty sheet with the headers and two example rows.

    Served ahead of /{word_id} in this file on purpose: FastAPI matches in
    declaration order, and a route added after it would be shadowed by the
    UUID path -- which fails as a 422 about an invalid UUID rather than as
    anything that points at the real problem.
    """
    return Response(
        content=sheets.template(),
        media_type=XLSX_TYPE,
        headers={"Content-Disposition": 'attachment; filename="spell-bee-word-template.xlsx"'},
    )


@router.get("/export", summary="Export the word list")
async def export_words(
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_READ))],
    q: Annotated[str | None, Query(max_length=100)] = None,
    level: Annotated[int | None, Query(ge=1, le=2)] = None,
    class_number: Annotated[int | None, Query(ge=MIN_CLASS, le=MAX_CLASS)] = None,
    scope: Annotated[Scope | None, Query()] = None,
    updated_since: Annotated[datetime | None, Query()] = None,
) -> Response:
    """Exactly the filters the list screen is showing, as a spreadsheet.

    Same parameters as `GET /words` and the same shape the importer reads,
    so an export can be edited and sent straight back. A prettier
    export-only layout would be a file nobody can re-import, which for a
    list that lives in Excel loses the point.
    """
    rows = await service.list_all_for_export(
        session,
        q=q,
        level=level,
        class_number=class_number,
        scope=scope,
        updated_since=updated_since,
    )
    return Response(
        content=sheets.export(rows),
        media_type=XLSX_TYPE,
        headers={
            "Content-Disposition": f'attachment; filename="{sheets.filename("spell-bee-words")}"'
        },
    )


@router.post("/import", summary="Import words from a spreadsheet")
async def import_words(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_WRITE))],
    queue: TaskQueueDep,
    file: Annotated[UploadFile, File(description="An .xlsx file.")],
    dry_run: Annotated[
        bool, Query(description="Validate and report without writing anything.")
    ] = False,
) -> Envelope[ImportReportOut]:
    """Apply a spreadsheet, or preview what applying it would do.

    `dry_run=true` runs every step except the commit, so the preview comes
    from the code that does the work rather than a second implementation of
    the same rules that can drift from it.

    Words are matched by spelling. A word missing from the file is **not**
    withdrawn: an import that deletes by omission turns a partial
    spreadsheet into a catastrophe, and somebody will one day import a file
    containing only the twelve words they just wrote.
    """
    data = await read_upload(file)
    try:
        report = await service.import_words(
            session, data, dry_run=dry_run, queue=queue, filename=file.filename
        )
    except sheets.SheetError as exc:
        # The message is written for the person holding the file.
        raise ProblemError(422, ErrorCode.UNPROCESSABLE, str(exc)) from exc

    return envelope(ImportReportOut.model_validate(report), _rid(request))


@router.get("/{word_id}", summary="One word", response_model=Envelope[WordOut])
async def get_word(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_READ))],
    settings: SettingsDep,
    word_id: uuid.UUID,
) -> Envelope[WordOut]:
    row = await service.get_word(session, word_id)
    return envelope(WordOut.of(row, settings), _rid(request))


# --- writes. SH-014 adds require_role(Organiser) to the three below.


@router.post(
    "",
    summary="Add a word",
    response_model=Envelope[WordOut],
    status_code=status.HTTP_201_CREATED,
)
async def create_word(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_WRITE))],
    settings: SettingsDep,
    queue: TaskQueueDep,
    body: WordIn,
) -> Envelope[WordOut]:
    row = await service.create_word(
        session,
        queue=queue,
        word=body.word,
        meaning=body.meaning,
        phonetic=body.phonetic,
        level=body.level,
        scope=body.scope,
        class_number=body.class_number,
    )
    return envelope(WordOut.of(row, settings), _rid(request))


@router.patch("/{word_id}", summary="Edit a word", response_model=Envelope[WordOut])
async def update_word(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_WRITE))],
    settings: SettingsDep,
    queue: TaskQueueDep,
    word_id: uuid.UUID,
    body: WordPatch,
) -> Envelope[WordOut]:
    # exclude_unset, not exclude_none: `{"meaning": null}` clears the meaning
    # and `{}` changes nothing, and the two have to stay distinguishable.
    row = await service.update_word(
        session, word_id, body.model_dump(exclude_unset=True), queue=queue
    )
    return envelope(WordOut.of(row, settings), _rid(request))


@router.delete("/{word_id}", summary="Withdraw a word", response_model=Envelope[WordOut])
async def delete_word(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_WRITE))],
    settings: SettingsDep,
    word_id: uuid.UUID,
) -> Envelope[WordOut]:
    """Soft. The row stays, so a session that already asked it still resolves.

    Returns the withdrawn row rather than 204, because its `version` is what
    tells the caller which sync will carry the withdrawal.
    """
    row = await service.delete_word(session, word_id)
    return envelope(WordOut.of(row, settings), _rid(request))
