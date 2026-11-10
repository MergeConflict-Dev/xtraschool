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

Writes are also not audited yet. SH-015 builds `audit_log`, and the word list
is exactly the kind of thing section 2 wants a trail for — who withdrew a
word three days before a contest is a question somebody will ask.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Query, Request, status
from pydantic import BaseModel, ConfigDict, Field

from extraschool_api.api.deps import CurrentUserDep
from extraschool_api.api.envelope import Envelope, Page, envelope
from extraschool_api.api.pagination import PageParamsDep
from extraschool_api.db import SessionDep
from extraschool_api.models.word import (
    MAX_MEANING_LENGTH,
    MAX_WORD_LENGTH,
    Scope,
    Word,
)
from extraschool_api.services import words as service

router = APIRouter(prefix="/words", tags=["spellbee"])


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class WordOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    word: str
    meaning: str | None
    level: int
    scope: Scope
    #: Monotonic, from a database sequence. The examiner app syncs with
    #: `?since=<version>`; a human reads it to see what sync will deliver.
    version: int
    has_audio: bool
    #: Null until PT-039 generates the audio and SH-017 can sign a URL for
    #: it. Present in the schema now because this response is the contract
    #: the generated TypeScript client and the desktop app are both written
    #: against, and adding a field later costs a client regeneration and a
    #: desktop release.
    audio_url: str | None = None
    #: SHA-256 of the MP3, for the desktop app to verify its download
    #: against. A half-written file plays as silence in front of a room.
    audio_hash: str | None = None
    created_at: datetime
    updated_at: datetime

    @classmethod
    def of(cls, row: Word) -> WordOut:
        out = cls.model_validate(row)
        return out.model_copy(update={"audio_url": service.audio_url_for(row)})


class WordIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    word: str = Field(min_length=1, max_length=MAX_WORD_LENGTH)
    meaning: str | None = Field(default=None, max_length=MAX_MEANING_LENGTH)
    level: int = Field(ge=1, le=2)
    scope: Scope = Scope.BOTH


class WordPatch(BaseModel):
    """Every field optional, and `None` means "clear it" only for `meaning`.

    `extra="forbid"` so a misspelled field name is a 422 rather than a silent
    no-op save — which, because the trigger bumps `version` on any UPDATE,
    would also tell every examiner to re-download a word that did not change.
    """

    model_config = ConfigDict(extra="forbid")

    word: str | None = Field(default=None, min_length=1, max_length=MAX_WORD_LENGTH)
    meaning: str | None = Field(default=None, max_length=MAX_MEANING_LENGTH)
    level: int | None = Field(default=None, ge=1, le=2)
    scope: Scope | None = None


@router.get("", summary="List words", response_model=Page[WordOut])
async def list_words(
    request: Request,
    session: SessionDep,
    _user: CurrentUserDep,
    params: PageParamsDep,
    q: Annotated[
        str | None,
        Query(max_length=100, description="Substring of the word or its meaning."),
    ] = None,
    level: Annotated[int | None, Query(ge=1, le=2)] = None,
    scope: Annotated[
        Scope | None,
        Query(
            description=(
                "Words an examiner running this contest would draw. "
                "'national' includes words marked 'both'."
            )
        ),
    ] = None,
    updated_since: Annotated[
        datetime | None,
        Query(description="Only words edited at or after this time."),
    ] = None,
) -> Page[WordOut]:
    result = await service.list_words(
        session, params=params, q=q, level=level, scope=scope, updated_since=updated_since
    )
    meta = result.meta.model_copy(update={"request_id": _rid(request)})
    return Page[WordOut](data=[WordOut.of(row) for row in result.rows], meta=meta)


@router.get("/{word_id}", summary="One word", response_model=Envelope[WordOut])
async def get_word(
    request: Request, session: SessionDep, _user: CurrentUserDep, word_id: uuid.UUID
) -> Envelope[WordOut]:
    row = await service.get_word(session, word_id)
    return envelope(WordOut.of(row), _rid(request))


# --- writes. SH-014 adds require_role(Organiser) to the three below.


@router.post(
    "",
    summary="Add a word",
    response_model=Envelope[WordOut],
    status_code=status.HTTP_201_CREATED,
)
async def create_word(
    request: Request, session: SessionDep, _user: CurrentUserDep, body: WordIn
) -> Envelope[WordOut]:
    row = await service.create_word(
        session, word=body.word, meaning=body.meaning, level=body.level, scope=body.scope
    )
    return envelope(WordOut.of(row), _rid(request))


@router.patch("/{word_id}", summary="Edit a word", response_model=Envelope[WordOut])
async def update_word(
    request: Request,
    session: SessionDep,
    _user: CurrentUserDep,
    word_id: uuid.UUID,
    body: WordPatch,
) -> Envelope[WordOut]:
    # exclude_unset, not exclude_none: `{"meaning": null}` clears the meaning
    # and `{}` changes nothing, and the two have to stay distinguishable.
    row = await service.update_word(session, word_id, body.model_dump(exclude_unset=True))
    return envelope(WordOut.of(row), _rid(request))


@router.delete("/{word_id}", summary="Withdraw a word", response_model=Envelope[WordOut])
async def delete_word(
    request: Request, session: SessionDep, _user: CurrentUserDep, word_id: uuid.UUID
) -> Envelope[WordOut]:
    """Soft. The row stays, so a session that already asked it still resolves.

    Returns the withdrawn row rather than 204, because its `version` is what
    tells the caller which sync will carry the withdrawal.
    """
    row = await service.delete_word(session, word_id)
    return envelope(WordOut.of(row), _rid(request))
