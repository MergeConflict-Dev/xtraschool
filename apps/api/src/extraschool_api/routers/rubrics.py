"""Question papers and their rubrics (PT-017).

GET    /evaluations/{id}/rubrics                     papers, and which class sits which
POST   /evaluations/{id}/rubrics                     add a paper (its version 1)
POST   /evaluations/{id}/rubrics/standard            load the standard set (new contests)
PUT    /evaluations/{id}/rubrics/{rubric_id}         save a paper; may make a new version
DELETE /evaluations/{id}/rubrics/{rubric_id}         remove a paper nothing was marked on
GET    /evaluations/{id}/rubrics/{rubric_id}/versions

Anyone who can see the contest can read how it is marked; changing it is an
organiser's (RUBRIC_WRITE), because a change after marking makes marks stale.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, Field

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Acknowledged, Envelope, envelope
from extraschool_api.db import SessionDep
from extraschool_api.models.rubric import MAX_PAPER_NAME, RubricVersion
from extraschool_api.security.permissions import Permission
from extraschool_api.services import rubrics as service

router = APIRouter(prefix="/evaluations/{evaluation_id}/rubrics", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.EVALUATIONS_READ))]
WriteDep = Annotated[Principal, Depends(require(Permission.RUBRIC_WRITE))]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class CriterionIn(BaseModel):
    name: str = Field(max_length=200)
    max: int = Field(ge=1, le=service.MAX_MARK)
    #: What to look for -- given to the AI with the criterion.
    guide: str = Field(default="", max_length=500)


class PaperIn(BaseModel):
    name: str = Field(max_length=MAX_PAPER_NAME + 20)
    #: LKG -2, UKG -1, Class I 1 ... Class XII 12.
    classes: list[int] = Field(max_length=20)
    criteria: list[CriterionIn] = Field(max_length=service.MAX_CRITERIA + 5)

    def to_service(self) -> service.PaperIn:
        return service.PaperIn(
            name=self.name,
            classes=self.classes,
            criteria=[service.CriterionIn(c.name, c.max, c.guide) for c in self.criteria],
        )


class CriterionOut(BaseModel):
    key: str
    name: str
    max: int
    guide: str


class PaperOut(BaseModel):
    id: uuid.UUID
    name: str
    classes: list[int]
    class_labels: list[str]
    version: int
    criteria: list[CriterionOut]
    total: int
    #: Students in the master whose class sits this paper.
    students: int
    #: Sheets marked on this version; saving a change will make a new one.
    scored: int
    #: Sheets of these classes marked on another version, waiting to be re-marked.
    stale: int
    saved_at: datetime

    @classmethod
    def of(cls, state: service.PaperState) -> PaperOut:
        criteria = [CriterionOut(**c) for c in state.version.criteria]
        return cls(
            id=state.rubric.id,
            name=state.rubric.name,
            classes=state.rubric.classes,
            class_labels=[service.class_label(k) for k in state.rubric.classes],
            version=state.version.version,
            criteria=criteria,
            total=sum(c.max for c in criteria),
            students=state.students,
            scored=state.scored,
            stale=state.stale,
            saved_at=state.version.updated_at,
        )


class ClassOut(BaseModel):
    key: int
    label: str
    students: int
    #: The paper this class sits; null when it sits none yet.
    paper_id: uuid.UUID | None


class RubricsOut(BaseModel):
    papers: list[PaperOut]
    classes: list[ClassOut]
    #: Offer "Load the standard papers": a set exists and nothing is made yet.
    can_load_standard: bool


class PaperSavedOut(BaseModel):
    paper: PaperOut
    #: True when the save froze a version that had marked sheets.
    new_version: bool


class VersionOut(BaseModel):
    version: int
    criteria: list[CriterionOut]
    total: int
    scored: int
    saved_at: datetime

    @classmethod
    def of(cls, version: RubricVersion, scored: int) -> VersionOut:
        criteria = [CriterionOut(**c) for c in version.criteria]
        return cls(
            version=version.version,
            criteria=criteria,
            total=sum(c.max for c in criteria),
            scored=scored,
            saved_at=version.updated_at,
        )


def _overview_out(found: service.Overview) -> RubricsOut:
    return RubricsOut(
        papers=[PaperOut.of(p) for p in found.papers],
        classes=[
            ClassOut(key=c.key, label=c.label, students=c.students, paper_id=c.paper_id)
            for c in found.classes
        ],
        can_load_standard=found.can_load_standard,
    )


@router.get("", summary="The contest's papers and rubrics", response_model=Envelope[RubricsOut])
async def list_rubrics(
    request: Request, evaluation_id: uuid.UUID, session: SessionDep, _principal: ReadDep
) -> Envelope[RubricsOut]:
    return envelope(_overview_out(await service.overview(session, evaluation_id)), _rid(request))


@router.post(
    "",
    summary="Add a question paper",
    status_code=status.HTTP_201_CREATED,
    response_model=Envelope[PaperOut],
)
async def create_rubric(
    request: Request,
    evaluation_id: uuid.UUID,
    body: PaperIn,
    session: SessionDep,
    principal: WriteDep,
) -> Envelope[PaperOut]:
    state = await service.create(
        session, evaluation_id, body.to_service(), saved_by=principal.user.id
    )
    return envelope(PaperOut.of(state), _rid(request))


@router.post("/standard", summary="Load the standard papers", response_model=Envelope[RubricsOut])
async def load_standard_rubrics(
    request: Request, evaluation_id: uuid.UUID, session: SessionDep, principal: WriteDep
) -> Envelope[RubricsOut]:
    found = await service.load_standard(session, evaluation_id, saved_by=principal.user.id)
    return envelope(_overview_out(found), _rid(request))


@router.put("/{rubric_id}", summary="Save a question paper", response_model=Envelope[PaperSavedOut])
async def update_rubric(
    request: Request,
    evaluation_id: uuid.UUID,
    rubric_id: uuid.UUID,
    body: PaperIn,
    session: SessionDep,
    principal: WriteDep,
) -> Envelope[PaperSavedOut]:
    state, made = await service.update(
        session, evaluation_id, rubric_id, body.to_service(), saved_by=principal.user.id
    )
    return envelope(PaperSavedOut(paper=PaperOut.of(state), new_version=made), _rid(request))


@router.delete(
    "/{rubric_id}", summary="Remove a question paper", response_model=Envelope[Acknowledged]
)
async def delete_rubric(
    request: Request,
    evaluation_id: uuid.UUID,
    rubric_id: uuid.UUID,
    session: SessionDep,
    _principal: WriteDep,
) -> Envelope[Acknowledged]:
    await service.remove(session, evaluation_id, rubric_id)
    return envelope(Acknowledged(), _rid(request))


@router.get(
    "/{rubric_id}/versions",
    summary="A paper's rubric versions, newest first",
    response_model=Envelope[list[VersionOut]],
)
async def list_rubric_versions(
    request: Request,
    evaluation_id: uuid.UUID,
    rubric_id: uuid.UUID,
    session: SessionDep,
    _principal: ReadDep,
) -> Envelope[list[VersionOut]]:
    found = await service.versions(session, evaluation_id, rubric_id)
    return envelope([VersionOut.of(v, n) for v, n in found], _rid(request))
