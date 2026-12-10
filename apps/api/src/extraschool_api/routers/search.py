"""Global search (PT-034). The rules are in services/search.py."""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, ConfigDict

from extraschool_api.api.deps import CurrentUserDep
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.db import SessionDep
from extraschool_api.services import search as service

router = APIRouter(prefix="/search", tags=["search"])


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class ContestHitOut(_Out):
    id: uuid.UUID
    name: str
    year: int
    module: str
    status: str
    theme: str | None


class StudentHitOut(_Out):
    id: uuid.UUID
    reg_no: str
    name: str
    class_label: str
    school: str
    evaluation_id: uuid.UUID
    contest: str
    module: str
    year: int
    #: The submission, once sheets have come in for this student.
    entry_id: uuid.UUID | None
    progress: service.Progress


class SchoolHitOut(_Out):
    school: str
    state: str
    students: int
    evaluation_id: uuid.UUID
    contest: str
    year: int


class WordHitOut(_Out):
    id: uuid.UUID
    word: str
    level: int
    class_number: int | None
    scope: str


class ContestGroupOut(_Out):
    rows: list[ContestHitOut]
    more: bool


class StudentGroupOut(_Out):
    rows: list[StudentHitOut]
    more: bool


class SchoolGroupOut(_Out):
    rows: list[SchoolHitOut]
    more: bool


class WordGroupOut(_Out):
    rows: list[WordHitOut]
    more: bool


class SearchOut(_Out):
    contests: ContestGroupOut
    students: StudentGroupOut
    schools: SchoolGroupOut
    words: WordGroupOut


@router.get("", summary="Search everything you may see", response_model=Envelope[SearchOut])
async def search(
    request: Request,
    user: CurrentUserDep,
    session: SessionDep,
    q: Annotated[str, Query(max_length=200)] = "",
) -> Envelope[SearchOut]:
    """Contests, students, schools and words matching `q`, a few of each.

    Anyone signed in may ask; what comes back is scoped to their grants.
    Fewer than two characters is an empty answer rather than an error, so
    the box can call this as somebody types.
    """
    found = await service.search(session, user.id, q)
    return envelope(SearchOut.model_validate(found), getattr(request.state, "request_id", None))
