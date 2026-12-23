"""The Evaluate step: marking runs (PT-022).

GET  /evaluations/{id}/evaluate                     counts, the quote, recent runs
POST /evaluations/{id}/evaluate                     start a run (pending or stale)
GET  /evaluations/{id}/runs/{run_id}                one run's progress
POST /evaluations/{id}/runs/{run_id}/stop           stop it after the sheet in hand
GET  /evaluations/{id}/evaluate/entries             "Check a student": find a submission
GET  /evaluations/{id}/evaluate/options             what its filters can be set to
POST /evaluations/{id}/evaluate/remove              remove the marks, back to pending
POST /evaluations/{id}/entries/{entry_id}/evaluate  mark one submission now

`?folder=` scopes the counts and a run to one folder's subtree; `?batch=`
(100, 250, 500 or 1,000) is the size the quote is for, and a run's size.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, status
from pydantic import BaseModel, Field

from extraschool_api.api.deps import ObjectStoreDep, Principal, TaskQueueDep, require
from extraschool_api.api.envelope import Envelope, Page, PageMeta, envelope
from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.db import SessionDep, SettingsDep
from extraschool_api.models.scoring_run import RunKind
from extraschool_api.security.permissions import Permission
from extraschool_api.services import runs as service
from extraschool_api.services.scorer import ScorerProvider, build_scorer

router = APIRouter(prefix="/evaluations/{evaluation_id}", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.ENTRIES_READ))]
RunDep = Annotated[Principal, Depends(require(Permission.SCORING_RUN))]


def scorer(settings: SettingsDep) -> ScorerProvider:
    return build_scorer(settings)


ScorerDep = Annotated[ScorerProvider, Depends(scorer)]
FolderQuery = Annotated[uuid.UUID | None, Query(alias="folder")]


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class CountsOut(BaseModel):
    """Each submission counted once: the five add up to `entries`."""

    entries: int
    pending: int
    scored: int
    stale: int
    no_paper: int
    duplicate: int
    #: Pending or stale, but in the list of the run that is going.
    waiting: int


class EstimateOut(BaseModel):
    entries: int
    sheets: int
    #: What marking them will cost, in US dollars. Zero on the stand-in.
    cost_usd: Decimal


class QuoteOut(BaseModel):
    """Everything waiting, and the next batch of it."""

    entries: int
    sheets: int
    cost_usd: Decimal
    #: What the next press of the button marks, and costs.
    next_batch: EstimateOut
    #: Presses it would take at this batch size.
    batches: int


class FailureOut(BaseModel):
    entry_id: uuid.UUID
    student: str
    reg_no: str
    error: str


class RunOut(BaseModel):
    id: uuid.UUID
    kind: RunKind
    status: str
    folder: str | None
    total: int
    scored: int
    failed: int
    #: Pages in the batch, and what they were quoted at when it started.
    sheets: int
    quoted_usd: Decimal
    #: What was actually spent.
    cost_usd: Decimal
    provider: str
    model: str
    started_by: str | None
    started_at: datetime
    finished_at: datetime | None
    stop_reason: str | None
    #: When the run last marked (or failed) a sheet, or started.
    last_progress_at: datetime
    #: Still `running`, but nothing has moved for SCORING_STALL_S: the job
    #: behind it has most likely died. Stop, then Evaluate, carries on.
    stalled: bool
    #: The first few that could not be marked, with why.
    failures: list[FailureOut]

    @classmethod
    def of(cls, state: service.RunState, stall_s: int) -> RunOut:
        run = state.run
        stalled = run.status == "running" and run.updated_at < datetime.now(UTC) - timedelta(
            seconds=stall_s
        )
        return cls(
            id=run.id,
            kind=RunKind(run.kind),
            status=run.status,
            folder=state.folder,
            total=run.total,
            scored=run.scored,
            failed=run.failed,
            sheets=run.sheets,
            quoted_usd=run.quoted_usd,
            cost_usd=run.cost_usd,
            provider=run.provider,
            model=run.model,
            started_by=state.started_by,
            started_at=run.created_at,
            finished_at=run.finished_at,
            stop_reason=run.stop_reason,
            last_progress_at=run.updated_at,
            stalled=stalled,
            failures=[
                FailureOut(entry_id=f.entry_id, student=f.student, reg_no=f.reg_no, error=f.error)
                for f in state.failures
            ],
        )


class EvaluateOut(BaseModel):
    counts: CountsOut
    #: The batch size these quotes are for, and the sizes there are.
    batch_size: int
    batch_sizes: list[int]
    #: The quote for *Evaluate next n*, before anything starts.
    pending: QuoteOut
    #: The quote for *Re-evaluate*.
    stale: QuoteOut
    #: Classes with submissions that sit no paper.
    unmarked_classes: list[str]
    provider: str
    model: str
    #: True while the stand-in scorer is marking: the marks are made up.
    stand_in: bool
    cap_usd: Decimal
    #: Rupees to the dollar, for showing the quotes and spend in rupees.
    inr_per_usd: Decimal
    #: Newest first; the first is the one going, when one is.
    runs: list[RunOut]
    #: What the AI has cost this contest so far, in US dollars.
    spent_usd: Decimal
    #: Everything not marked yet, and what marking it should cost.
    to_mark: EstimateOut
    #: What one page costs to mark now: the quote for re-evaluating a few.
    page_usd: Decimal


class StartRunIn(BaseModel):
    kind: RunKind = RunKind.PENDING
    folder_id: uuid.UUID | None = None
    #: How many submissions this run takes: 100, 250, 500 or 1,000.
    batch_size: int = service.DEFAULT_BATCH


class EntryScoreOut(BaseModel):
    entry_id: uuid.UUID
    student: str
    reg_no: str
    class_label: str
    school: str
    sheets: int
    state: service.Shown
    paper: str | None
    out_of: int | None
    total: Decimal | None
    flags: list[str]
    #: The paper version the shown total was marked on.
    marked_version: int | None
    #: Decided on in Human check, so its marks cannot be removed here.
    checked: bool
    #: That decision: accepted, changed, flagged or confirmed.
    decision: str | None = None


class SectionOut(BaseModel):
    rubric_id: uuid.UUID
    name: str


class EntryOptionsOut(BaseModel):
    sections: list[SectionOut]
    #: The states the students come from.
    regions: list[str]
    schools: list[str]
    #: Empty string for students with no coordinator.
    coordinators: list[str]


class RemoveMarksIn(BaseModel):
    entry_ids: list[uuid.UUID] = Field(min_length=1, max_length=service.MAX_REMOVE)


class RemovedOut(BaseModel):
    #: How many had marks, and now have none.
    count: int


class ScoredOut(BaseModel):
    entry_id: uuid.UUID
    total: Decimal
    flags: list[str]
    #: False when it was already marked on the current version.
    new: bool


def _estimate(found: service.Estimate) -> EstimateOut:
    return EstimateOut(entries=found.entries, sheets=found.sheets, cost_usd=found.cost_usd)


def _quote(found: service.Quote) -> QuoteOut:
    return QuoteOut(
        entries=found.all.entries,
        sheets=found.all.sheets,
        cost_usd=found.all.cost_usd,
        next_batch=_estimate(found.next),
        batches=found.batches,
    )


@router.get(
    "/evaluate",
    summary="What is marked, what is not, and the quote",
    response_model=Envelope[EvaluateOut],
)
async def evaluate_overview(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    settings: SettingsDep,
    _: ReadDep,
    the_scorer: ScorerDep,
    folder: FolderQuery = None,
    batch: int = service.DEFAULT_BATCH,
) -> Envelope[EvaluateOut]:
    found = await service.overview(session, the_scorer, settings, evaluation_id, folder, batch)
    counts = found.counts
    return envelope(
        EvaluateOut(
            counts=CountsOut(
                entries=sum(counts.values()),
                pending=counts["pending"] - found.waiting.get("pending", 0),
                scored=counts["scored"],
                stale=counts["stale"] - found.waiting.get("stale", 0),
                no_paper=counts["no_paper"],
                duplicate=counts["duplicate"],
                waiting=sum(found.waiting.values()),
            ),
            batch_size=found.batch_size,
            batch_sizes=list(service.BATCH_SIZES),
            pending=_quote(found.pending),
            stale=_quote(found.stale),
            unmarked_classes=found.unmarked_classes,
            provider=found.provider,
            model=found.model,
            stand_in=found.stand_in,
            cap_usd=found.cap_usd,
            inr_per_usd=settings.inr_per_usd,
            runs=[RunOut.of(run, settings.scoring_stall_s) for run in found.runs],
            spent_usd=found.spent_usd,
            to_mark=_estimate(found.to_mark),
            page_usd=found.page_usd,
        ),
        _rid(request),
    )


@router.post(
    "/evaluate",
    summary="Start a marking run",
    status_code=status.HTTP_201_CREATED,
    response_model=Envelope[RunOut],
)
async def start_run(
    request: Request,
    evaluation_id: uuid.UUID,
    body: StartRunIn,
    session: SessionDep,
    settings: SettingsDep,
    queue: TaskQueueDep,
    principal: RunDep,
    the_scorer: ScorerDep,
) -> Envelope[RunOut]:
    if body.kind not in (RunKind.PENDING, RunKind.STALE):
        raise ProblemError(
            422,
            ErrorCode.VALIDATION_FAILED,
            "A run marks what is pending or to re-mark. Re-evaluate chosen students instead.",
        )
    run = await service.start(
        session,
        queue,
        the_scorer,
        evaluation_id,
        kind=body.kind,
        folder_id=body.folder_id,
        started_by=principal.user.id,
        batch_size=body.batch_size,
    )
    return envelope(RunOut.of(run, settings.scoring_stall_s), _rid(request))


@router.get("/runs/{run_id}", summary="A run's progress", response_model=Envelope[RunOut])
async def get_run(
    request: Request,
    evaluation_id: uuid.UUID,
    run_id: uuid.UUID,
    session: SessionDep,
    settings: SettingsDep,
    _: ReadDep,
) -> Envelope[RunOut]:
    found = await service.get(session, evaluation_id, run_id)
    return envelope(RunOut.of(found, settings.scoring_stall_s), _rid(request))


@router.post("/runs/{run_id}/stop", summary="Stop a run", response_model=Envelope[RunOut])
async def stop_run(
    request: Request,
    evaluation_id: uuid.UUID,
    run_id: uuid.UUID,
    session: SessionDep,
    settings: SettingsDep,
    principal: RunDep,
) -> Envelope[RunOut]:
    run = await service.stop(session, evaluation_id, run_id, by=principal.user.name)
    return envelope(RunOut.of(run, settings.scoring_stall_s), _rid(request))


@router.get(
    "/evaluate/entries",
    summary="Find submissions and their marks",
    response_model=Page[EntryScoreOut],
)
async def list_entry_scores(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _: ReadDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
    state: service.Shown | None = None,
    folder: FolderQuery = None,
    section: uuid.UUID | None = None,
    region: Annotated[str | None, Query(max_length=100)] = None,
    school: Annotated[str | None, Query(max_length=300)] = None,
    coordinator: Annotated[
        str | None,
        Query(max_length=200, description="Empty for students with no coordinator."),
    ] = None,
    sort: service.Sort = "name",
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=max(service.PAGE_SIZES))] = service.PAGE_SIZE,
) -> Page[EntryScoreOut]:
    rows, total = await service.entries(
        session,
        evaluation_id,
        q=q,
        state=state,
        folder_id=folder,
        section=section,
        region=region,
        school=school,
        coordinator=coordinator,
        sort=sort,
        page=page,
        page_size=page_size,
    )
    return Page[EntryScoreOut](
        data=[
            EntryScoreOut(
                entry_id=r.entry_id,
                student=r.student,
                reg_no=r.reg_no,
                class_label=r.class_label,
                school=r.school,
                sheets=r.sheets,
                state=r.state,
                paper=r.paper,
                out_of=r.out_of,
                total=r.total,
                flags=r.flags,
                marked_version=r.marked_version,
                checked=r.checked,
                decision=r.decision,
            )
            for r in rows
        ],
        meta=PageMeta(
            request_id=_rid(request),
            has_more=(page - 1) * page_size + len(rows) < total,
            total=total,
        ),
    )


@router.post(
    "/entries/{entry_id}/evaluate",
    summary="Mark one submission now",
    response_model=Envelope[ScoredOut],
)
async def evaluate_entry(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    session: SessionDep,
    store: ObjectStoreDep,
    principal: RunDep,
    the_scorer: ScorerDep,
) -> Envelope[ScoredOut]:
    scored = await service.evaluate_one(
        session, store, the_scorer, evaluation_id, entry_id, started_by=principal.user.id
    )
    result = scored.result
    return envelope(
        ScoredOut(
            entry_id=result.entry_id, total=result.total, flags=list(result.flags), new=scored.new
        ),
        _rid(request),
    )


@router.get(
    "/evaluate/options",
    summary="What the Check a student filters can be set to",
    response_model=Envelope[EntryOptionsOut],
)
async def entry_score_options(
    request: Request,
    evaluation_id: uuid.UUID,
    session: SessionDep,
    _: ReadDep,
) -> Envelope[EntryOptionsOut]:
    found = await service.entry_options(session, evaluation_id)
    return envelope(
        EntryOptionsOut(
            sections=[SectionOut(rubric_id=s.rubric_id, name=s.name) for s in found.sections],
            regions=found.regions,
            schools=found.schools,
            coordinators=found.coordinators,
        ),
        _rid(request),
    )


@router.post(
    "/evaluate/remove",
    summary="Remove the marks, so the submissions are pending again",
    response_model=Envelope[RemovedOut],
)
async def remove_marks(
    request: Request,
    evaluation_id: uuid.UUID,
    body: RemoveMarksIn,
    session: SessionDep,
    _: RunDep,
) -> Envelope[RemovedOut]:
    count = await service.remove_marks(session, evaluation_id, body.entry_ids)
    return envelope(RemovedOut(count=count), _rid(request))


class RevaluateIn(BaseModel):
    entry_ids: list[uuid.UUID] = Field(min_length=1, max_length=service.MAX_REMOVE)


@router.post(
    "/evaluate/revaluate",
    summary="Mark these again, strictly, as a run",
    status_code=status.HTTP_201_CREATED,
    response_model=Envelope[RunOut],
)
async def revaluate(
    request: Request,
    evaluation_id: uuid.UUID,
    body: RevaluateIn,
    session: SessionDep,
    settings: SettingsDep,
    queue: TaskQueueDep,
    principal: RunDep,
    the_scorer: ScorerDep,
) -> Envelope[RunOut]:
    """Each keeps its marks until the new ones arrive; checked ones are refused."""
    run = await service.revaluate(
        session,
        queue,
        the_scorer,
        evaluation_id,
        body.entry_ids,
        started_by=principal.user.id,
    )
    return envelope(RunOut.of(run, settings.scoring_stall_s), _rid(request))


@router.post(
    "/entries/{entry_id}/revaluate",
    summary="Mark one submission again now, strictly",
    response_model=Envelope[ScoredOut],
)
async def revaluate_entry(
    request: Request,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    session: SessionDep,
    store: ObjectStoreDep,
    principal: RunDep,
    the_scorer: ScorerDep,
) -> Envelope[ScoredOut]:
    scored = await service.revaluate_one(
        session, store, the_scorer, evaluation_id, entry_id, started_by=principal.user.id
    )
    result = scored.result
    return envelope(
        ScoredOut(
            entry_id=result.entry_id, total=result.total, flags=list(result.flags), new=scored.new
        ),
        _rid(request),
    )
