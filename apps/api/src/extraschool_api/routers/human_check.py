"""The Human check step (PT-024).

GET  /evaluations/{id}/human-check                    the rule and the counts
PUT  /evaluations/{id}/human-check/rule               who gets checked
GET  /evaluations/{id}/human-check/queue              the cards, filtered and paged
GET  /evaluations/{id}/human-check/entries/{entry_id} one submission's marks and history
POST /evaluations/{id}/entries/{entry_id}/accept      accept the AI's marks
POST /evaluations/{id}/entries/{entry_id}/marks       a person's marks, with why
POST /evaluations/{id}/entries/{entry_id}/flag        flag it for the organiser
POST /evaluations/{id}/human-check/accept-all         accept what is left, unflagged
POST /evaluations/{id}/bulk-confirm                   confirm everything outside the check

`?folder=` scopes the counts, the queue and the two bulk actions to one
folder's subtree. Ranks are always worked out across the whole contest.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, Page, PageMeta, envelope
from extraschool_api.db import SessionDep
from extraschool_api.models.review import MAX_TOP_N, HumanCheckRule, TopScope
from extraschool_api.security.permissions import Permission
from extraschool_api.services import human_check as service

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.ENTRIES_READ))]
CheckDep = Annotated[Principal, Depends(require(Permission.HUMAN_CHECK))]
RuleDep = Annotated[Principal, Depends(require(Permission.RUBRIC_WRITE))]
FolderQuery = Annotated[uuid.UUID | None, Query(alias="folder")]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class RuleIn(BaseModel):
    top_n: int = Field(ge=0, le=MAX_TOP_N)
    top_scope: TopScope
    include_flagged: bool
    sample_pct: int = Field(ge=0, le=100)


class RuleOut(RuleIn):
    @classmethod
    def of(cls, found: HumanCheckRule) -> RuleOut:
        return cls(
            top_n=found.top_n,
            top_scope=TopScope(found.top_scope),
            include_flagged=found.include_flagged,
            sample_pct=found.sample_pct,
        )


class SummaryOut(BaseModel):
    marked: int
    not_marked: int
    in_check: int
    to_check: int
    checked: int
    flagged: int
    confirmed: int
    outside: int
    top: int
    ai_flagged: int
    sample: int
    acceptable: int


class HumanCheckOut(BaseModel):
    rule: RuleOut
    summary: SummaryOut


class CardOut(BaseModel):
    entry_id: uuid.UUID
    student: str
    reg_no: str
    class_label: str
    school: str
    state: str
    sheets: int
    ai_total: Decimal
    final_total: Decimal
    out_of: int
    rank: int
    rank_in: str
    why: list[service.Why]
    ai_flags: list[str]
    status: service.Status

    @classmethod
    def of(cls, card: service.Card) -> CardOut:
        return cls(**card.__dict__)


class ReviewCriterionOut(BaseModel):
    key: str
    name: str
    max: int
    guide: str
    ai_mark: Decimal
    ai_reason: str
    final_mark: Decimal


class HistoryOut(BaseModel):
    action: str
    total: Decimal | None
    reason: str | None
    by: str | None
    at: datetime
    version: int
    bulk: bool


class ReviewOut(BaseModel):
    card: CardOut
    #: Sent back with a decision, so it is refused if the sheet was marked
    #: again in between.
    ai_result_id: uuid.UUID
    paper: str
    version: int
    provider: str
    model: str
    note: str | None
    confidence: float | None
    criteria: list[ReviewCriterionOut]
    reason: str | None
    history: list[HistoryOut]

    @classmethod
    def of(cls, found: service.Detail) -> ReviewOut:
        return cls(
            card=CardOut.of(found.card),
            ai_result_id=found.ai_result_id,
            paper=found.paper,
            version=found.version,
            provider=found.provider,
            model=found.model,
            note=found.note,
            confidence=found.confidence,
            criteria=[ReviewCriterionOut(**c.__dict__) for c in found.criteria],
            reason=found.reason,
            history=[HistoryOut(**h.__dict__) for h in found.history],
        )


class AcceptIn(BaseModel):
    ai_result_id: uuid.UUID


class MarksIn(BaseModel):
    ai_result_id: uuid.UUID
    marks: dict[str, Decimal]
    reason: str | None = Field(default=None, max_length=service.MAX_REASON)


class FlagIn(BaseModel):
    ai_result_id: uuid.UUID
    note: str = Field(max_length=service.MAX_REASON)


class BulkOut(BaseModel):
    #: How many submissions the press decided.
    count: int


@router.get(
    "/human-check", summary="The rule and the counts", response_model=Envelope[HumanCheckOut]
)
async def human_check_summary(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _: ReadDep,
    folder: FolderQuery = None,
) -> Envelope[HumanCheckOut]:
    the_rule, found = await service.summary(session, evaluation_id, folder)
    return envelope(
        HumanCheckOut(rule=RuleOut.of(the_rule), summary=SummaryOut(**found.__dict__)),
        _rid(request),
    )


@router.put("/human-check/rule", summary="Who gets checked", response_model=Envelope[RuleOut])
async def set_human_check_rule(
    request: Request,
    evaluation_id: uuid.UUID,
    body: RuleIn,
    session: SessionDep,
    principal: RuleDep,
) -> Envelope[RuleOut]:
    found = await service.set_rule(
        session,
        evaluation_id,
        top_n=body.top_n,
        top_scope=body.top_scope,
        include_flagged=body.include_flagged,
        sample_pct=body.sample_pct,
        by=principal.user.id,
    )
    return envelope(RuleOut.of(found), _rid(request))


@router.get("/human-check/queue", summary="The cards to check", response_model=Page[CardOut])
async def human_check_queue(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _: ReadDep,
    show: service.Show = "to_check",
    why: service.Why | None = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    sort: service.Sort = "score",
    folder: FolderQuery = None,
    run: uuid.UUID | None = None,
    coordinator: Annotated[
        str | None,
        Query(max_length=200, description="Empty for students with no coordinator."),
    ] = None,
    page: Annotated[int, Query(ge=1)] = 1,
) -> Page[CardOut]:
    cards, total = await service.queue(
        session,
        evaluation_id,
        show=show,
        why=why,
        q=q,
        sort=sort,
        folder_id=folder,
        run_id=run,
        coordinator=coordinator,
        page=page,
    )
    return Page[CardOut](
        data=[CardOut.of(card) for card in cards],
        meta=PageMeta(
            request_id=_rid(request),
            has_more=(page - 1) * service.PAGE_SIZE + len(cards) < total,
            total=total,
        ),
    )


@router.get(
    "/human-check/entries/{entry_id}",
    summary="One submission's marks and history",
    response_model=Envelope[ReviewOut],
)
async def get_review(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    session: SessionDep,
    _: ReadDep,
) -> Envelope[ReviewOut]:
    found = await service.detail(session, evaluation_id, entry_id)
    return envelope(ReviewOut.of(found), _rid(request))


@router.post(
    "/entries/{entry_id}/accept",
    summary="Accept the AI's marks",
    response_model=Envelope[ReviewOut],
)
async def accept_marks(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    body: AcceptIn,
    session: SessionDep,
    principal: CheckDep,
) -> Envelope[ReviewOut]:
    await service.accept(session, evaluation_id, entry_id, body.ai_result_id, by=principal.user.id)
    found = await service.detail(session, evaluation_id, entry_id)
    return envelope(ReviewOut.of(found), _rid(request))


@router.post(
    "/entries/{entry_id}/marks",
    summary="A person's marks, with why",
    response_model=Envelope[ReviewOut],
)
async def save_marks(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    body: MarksIn,
    session: SessionDep,
    principal: CheckDep,
) -> Envelope[ReviewOut]:
    await service.change(
        session,
        evaluation_id,
        entry_id,
        body.ai_result_id,
        marks=body.marks,
        reason=body.reason,
        by=principal.user.id,
    )
    found = await service.detail(session, evaluation_id, entry_id)
    return envelope(ReviewOut.of(found), _rid(request))


@router.post(
    "/entries/{entry_id}/flag",
    summary="Flag it for the organiser",
    response_model=Envelope[ReviewOut],
)
async def flag_entry(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    body: FlagIn,
    session: SessionDep,
    principal: CheckDep,
) -> Envelope[ReviewOut]:
    await service.flag(
        session, evaluation_id, entry_id, body.ai_result_id, note=body.note, by=principal.user.id
    )
    found = await service.detail(session, evaluation_id, entry_id)
    return envelope(ReviewOut.of(found), _rid(request))


@router.post(
    "/human-check/accept-all",
    summary="Accept the AI's marks on what is left, unflagged",
    response_model=Envelope[BulkOut],
)
async def accept_all(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    principal: CheckDep,
    folder: FolderQuery = None,
) -> Envelope[BulkOut]:
    count = await service.accept_all(session, evaluation_id, folder, by=principal.user.id)
    return envelope(BulkOut(count=count), _rid(request))


@router.post(
    "/bulk-confirm",
    summary="Confirm the AI's marks outside the check",
    response_model=Envelope[BulkOut],
)
async def bulk_confirm(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    principal: CheckDep,
    folder: FolderQuery = None,
) -> Envelope[BulkOut]:
    count = await service.confirm_rest(session, evaluation_id, folder, by=principal.user.id)
    return envelope(BulkOut(count=count), _rid(request))
