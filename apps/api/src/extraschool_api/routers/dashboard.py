"""GET /evaluations/{id}/overview -- the Overview's numbers (PT-037).

Anyone who may read the contest sees the figures, the progress by class and
what needs attention. Recent activity is the audit log's last lines, so it
is there only for someone who may read the log (AUDIT_READ).
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.db import SessionDep, SettingsDep
from extraschool_api.routers.evaluate import EstimateOut, ScorerDep
from extraschool_api.routers.human_check import RuleOut
from extraschool_api.security.permissions import Permission
from extraschool_api.services import audit, runs
from extraschool_api.services import dashboard as service

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.EVALUATIONS_READ))]


class ClassProgressOut(BaseModel):
    label: str
    students: int
    received: int
    marked: int
    checked: int


class AttentionOut(BaseModel):
    missing: int
    duplicates: int
    unknown: int
    no_code: int
    no_paper: int
    stale: int
    to_check: int
    flagged: int


class ActivityOut(BaseModel):
    id: int
    at: datetime
    actor_name: str
    action: str
    what: str
    target: str | None
    detail: dict[str, Any]


class SpendOut(BaseModel):
    """What the AI has cost so far, and what the rest should cost."""

    spent_usd: Decimal
    to_mark: EstimateOut
    #: Rupees to the dollar, for showing both in rupees.
    inr_per_usd: Decimal
    #: True while the stand-in scorer marks: nothing is spent.
    stand_in: bool


class DashboardOut(BaseModel):
    students: int
    received: int
    marked: int
    checked: int
    by_class: list[ClassProgressOut]
    attention: AttentionOut
    rule: RuleOut
    #: Sheets the rule puts in front of a person.
    in_check: int
    #: Null when this person may not read the audit log.
    recent: list[ActivityOut] | None
    spend: SpendOut


@router.get("/overview", summary="The contest's Overview", response_model=Envelope[DashboardOut])
async def contest_overview(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    settings: SettingsDep,
    principal: ReadDep,
    the_scorer: ScorerDep,
) -> Envelope[DashboardOut]:
    may_audit = principal.can(Permission.AUDIT_READ)
    found = await service.dashboard(session, evaluation_id, with_recent=may_audit)
    left = await runs.to_mark(session, the_scorer, evaluation_id)
    spend = SpendOut(
        spent_usd=await runs.spent(session, evaluation_id),
        to_mark=EstimateOut(entries=left.entries, sheets=left.sheets, cost_usd=left.cost_usd),
        inr_per_usd=settings.inr_per_usd,
        stand_in=the_scorer.name == "fake",
    )
    return envelope(
        DashboardOut(
            students=found.students,
            received=found.received,
            marked=found.marked,
            checked=found.checked,
            by_class=[
                ClassProgressOut(
                    label=c.label,
                    students=c.students,
                    received=c.received,
                    marked=c.marked,
                    checked=c.checked,
                )
                for c in found.by_class
            ],
            attention=AttentionOut(**vars(found.attention)),
            rule=RuleOut.of(found.rule),
            in_check=found.in_check,
            recent=[
                ActivityOut(
                    id=line.id,
                    at=line.at,
                    actor_name=line.actor_name,
                    action=line.action,
                    what=audit.describe(line),
                    target=line.target,
                    detail=line.detail,
                )
                for line in found.recent
            ]
            if may_audit
            else None,
            spend=spend,
        ),
        getattr(request.state, "request_id", None),
    )
