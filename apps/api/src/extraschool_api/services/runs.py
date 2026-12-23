"""Marking runs: the Evaluate step (PT-022).

Every submission in a contest is in exactly one of these states, worked out
from the data rather than stored, so it can never disagree with the marks:

* ``no_paper``   -- the student's class sits no paper, so there is nothing
  to mark it against. Setup puts that right.
* ``duplicate``  -- the student has more than one submission. Which one
  counts is a person's decision (Reconcile), and marking both would put the
  student in the results twice.
* ``scored``     -- marked on the current version of its paper.
* ``stale``      -- marked, but only on an earlier version: the paper changed
  after it was marked. *Re-evaluate* marks it again; the old marks stay.
* ``pending``    -- not marked at all.

A run is started on the pending (or stale) submissions of the contest or of
one folder's subtree. It fixes its list when it starts, so its progress is
measured against a number that does not move, and it is worked through by a
chain of ``score_run`` tasks, a chunk each -- the same shape as reading a
PDF. A submission that cannot be marked is recorded as failed with the
reason, and stays pending, so the next run tries it again.

**A run is one batch.** A season can bring 20,000 submissions, and nobody
should press one button that sends all of them to a paid model: a run marks
the next 500 (or 100, 250, 1,000 -- `BATCH_SIZES`) in upload order, and the
next press marks the next batch. Before each one, the overview quotes what
that batch will cost and what everything still waiting would, and the run
keeps the figure it was quoted beside what it actually spent. Inside a run
the load is spread out the same way: `score_run` marks `SCORING_CHUNK` at a
time and queues the next chunk. The spend cap is the safety net behind the
quote, not the quote.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Literal

import structlog
from sqlalchemy import (
    Numeric,
    Select,
    Uuid,
    and_,
    case,
    cast,
    delete,
    exists,
    func,
    literal,
    null,
    or_,
    select,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from extraschool_api.api.errors import ErrorCode, ProblemError, conflict, not_found
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus
from extraschool_api.models.folder import Folder
from extraschool_api.models.intake import Entry
from extraschool_api.models.review import MarkReview
from extraschool_api.models.rubric import AiResult, Rubric, RubricVersion
from extraschool_api.models.scoring_run import (
    ItemStatus,
    RunKind,
    RunStatus,
    ScoringRun,
    ScoringRunItem,
)
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.services import audit, classes, intake, scoring
from extraschool_api.services.rubrics import class_key, class_label
from extraschool_api.services.scorer import ScorerProvider, ScorerReplyInvalid, build_scorer
from extraschool_api.services.storage import ObjectStore
from extraschool_api.services.tasks import TaskQueue, build_queue, task
from extraschool_api.settings import Settings

log = structlog.get_logger(__name__)

State = Literal["pending", "scored", "stale", "no_paper", "duplicate"]
STATES: tuple[State, ...] = ("pending", "scored", "stale", "no_paper", "duplicate")
#: What "Check a student" shows: a state, or ``waiting`` -- pending (or
#: stale) and in the list of the run that is going, so it is about to be
#: marked. Not a state of its own: the run fixes its list when it starts.
Shown = Literal["pending", "waiting", "scored", "stale", "no_paper", "duplicate"]
#: How "Check a student" is ordered.
Sort = Literal[
    "name",
    "name_desc",
    "marks_desc",
    "marks_asc",
    "section",
    "section_desc",
    "state",
    "state_desc",
]

#: Failures shown with a run. The rest are still counted.
FAILURES_SHOWN = 20
#: Runs shown on the screen, newest first.
RUNS_SHOWN = 5
PAGE_SIZE = 25
PAGE_SIZES: tuple[int, ...] = (10, 25, 50, 100)
#: Submissions one "Remove evaluation" may take.
MAX_REMOVE = 500
#: How many submissions one run may take. A fixed list rather than any
#: number, so the quote on the screen is always for a size someone chose.
BATCH_SIZES: tuple[int, ...] = (100, 250, 500, 1000)
DEFAULT_BATCH = 500


# ------------------------------------------------------------------ states


@dataclass(frozen=True)
class Paper:
    rubric_id: uuid.UUID
    name: str
    version_id: uuid.UUID
    version: int
    out_of: int


async def _papers_by_grade(db: AsyncSession, evaluation_id: uuid.UUID) -> dict[str, Paper]:
    """Each class spelling in the master, and the paper (current version) it sits."""
    latest = (
        select(RubricVersion.rubric_id, func.max(RubricVersion.version).label("v"))
        .where(RubricVersion.evaluation_id == evaluation_id)
        .group_by(RubricVersion.rubric_id)
        .subquery()
    )
    rows = await db.execute(
        select(Rubric, RubricVersion)
        .join(RubricVersion, RubricVersion.rubric_id == Rubric.id)
        .join(
            latest,
            and_(latest.c.rubric_id == Rubric.id, latest.c.v == RubricVersion.version),
        )
        .where(Rubric.evaluation_id == evaluation_id)
    )
    by_class: dict[int, Paper] = {}
    for rubric, version in rows.all():
        paper = Paper(
            rubric_id=rubric.id,
            name=rubric.name,
            version_id=version.id,
            version=version.version,
            out_of=sum(int(c["max"]) for c in version.criteria),
        )
        for key in rubric.classes:
            by_class[key] = paper

    grades = await db.scalars(
        select(Student.grade).where(Student.evaluation_id == evaluation_id).distinct()
    )
    found: dict[str, Paper] = {}
    for grade in grades:
        key = class_key(grade)
        if key is not None and key in by_class:
            found[grade] = by_class[key]
    return found


def _states(
    evaluation_id: uuid.UUID, papers: dict[str, Paper], folder: Folder | None
) -> Select[Any]:
    """One row per submission: its id, pages, student and state."""
    current: Any
    if papers:
        current = case(
            *[
                (Student.grade == grade, literal(paper.version_id, Uuid))
                for grade, paper in papers.items()
            ],
            else_=null(),
        )
    else:
        # Typed, or Postgres reads a bare NULL as text and the human check's
        # join on it fails for a contest that has sheets but no papers yet.
        current = cast(null(), Uuid)

    other = aliased(Entry)
    duplicate = (
        select(func.count())
        .select_from(other)
        .where(other.student_id == Entry.student_id)
        .scalar_subquery()
        > 1
    )
    on_current = exists().where(
        AiResult.entry_id == Entry.id, AiResult.rubric_version_id == current
    )
    marked = exists().where(AiResult.entry_id == Entry.id)
    state = case(
        (current.is_(None), "no_paper"),
        (duplicate, "duplicate"),
        (on_current, "scored"),
        (marked, "stale"),
        else_="pending",
    ).label("state")

    statement = (
        select(
            Entry.id.label("entry_id"),
            Entry.sheet_count.label("sheets"),
            Student.id.label("student_id"),
            Student.grade.label("grade"),
            Entry.created_at.label("created_at"),
            # The paper version a mark has to be on to count; the human
            # check joins on it.
            current.label("version_id"),
            state,
        )
        .join(Student, Student.id == Entry.student_id)
        .where(Entry.evaluation_id == evaluation_id)
    )
    if folder is not None:
        statement = statement.join(Folder, Folder.id == Entry.folder_id).where(
            Folder.path.startswith(folder.path)
        )
    return statement


def _in_run(entry_id: Any) -> Any:
    """True for a submission the run that is going has not reached yet."""
    return exists().where(
        ScoringRunItem.entry_id == entry_id,
        ScoringRunItem.status == ItemStatus.PENDING.value,
        ScoringRun.id == ScoringRunItem.run_id,
        ScoringRun.status == RunStatus.RUNNING.value,
    )


# ---------------------------------------------------------------- overview


@dataclass(frozen=True)
class Estimate:
    entries: int
    sheets: int
    cost_usd: Decimal


@dataclass(frozen=True)
class Quote:
    """Everything waiting, and the batch the next press would mark."""

    all: Estimate
    next: Estimate
    #: Presses of the button it would take at this batch size.
    batches: int


@dataclass(frozen=True)
class Failure:
    entry_id: uuid.UUID
    student: str
    reg_no: str
    error: str


@dataclass
class RunState:
    run: ScoringRun
    started_by: str | None
    folder: str | None
    failures: list[Failure] = field(default_factory=list)


@dataclass(frozen=True)
class Overview:
    counts: dict[State, int]
    #: Of the pending and of the stale, those in the list of the run that is
    #: going: "waiting" on the screen rather than pending or to re-mark.
    waiting: dict[str, int]
    batch_size: int
    pending: Quote
    stale: Quote
    #: Classes with submissions that sit no paper, e.g. ["LKG", "Class IV"].
    unmarked_classes: list[str]
    provider: str
    model: str
    stand_in: bool
    cap_usd: Decimal
    runs: list[RunState]
    #: What the AI has cost this contest so far, every run and every sheet
    #: marked from its row.
    spent_usd: Decimal
    #: Everything not marked yet -- pending, to re-mark, or waiting in the run
    #: going -- and what marking it is expected to cost.
    to_mark: Estimate
    #: What one page costs to mark now, for quoting a chosen few.
    page_usd: Decimal


async def spent(db: AsyncSession, evaluation_id: uuid.UUID) -> Decimal:
    """What the AI has cost this contest so far, in US dollars."""
    total = await db.scalar(
        select(func.coalesce(func.sum(ScoringRun.cost_usd), 0)).where(
            ScoringRun.evaluation_id == evaluation_id
        )
    )
    return Decimal(total or 0)


async def to_mark(db: AsyncSession, scorer: ScorerProvider, evaluation_id: uuid.UUID) -> Estimate:
    """Everything not marked yet in the contest, and what it should cost."""
    papers = await _papers_by_grade(db, evaluation_id)
    states = _states(evaluation_id, papers, None).subquery()
    n, pages = (
        await db.execute(
            select(func.count(), func.coalesce(func.sum(states.c.sheets), 0)).where(
                states.c.state.in_(("pending", "stale"))
            )
        )
    ).one()
    rate = await page_rate(db, scorer)
    return Estimate(entries=int(n), sheets=int(pages), cost_usd=rate * int(pages))


async def overview(
    db: AsyncSession,
    scorer: ScorerProvider,
    settings: Settings,
    evaluation_id: uuid.UUID,
    folder_id: uuid.UUID | None = None,
    batch_size: int = DEFAULT_BATCH,
) -> Overview:
    _check_batch(batch_size)
    await _contest(db, evaluation_id)
    folder = await _folder(db, evaluation_id, folder_id)
    papers = await _papers_by_grade(db, evaluation_id)
    states = _states(evaluation_id, papers, folder).subquery()

    counts: dict[State, int] = dict.fromkeys(STATES, 0)
    sheets: dict[str, int] = {}
    rows = await db.execute(
        select(states.c.state, func.count(), func.coalesce(func.sum(states.c.sheets), 0)).group_by(
            states.c.state
        )
    )
    for name, n, pages in rows.all():
        counts[name] = int(n)
        sheets[name] = int(pages)

    taken = await db.execute(
        select(states.c.state, func.count())
        .where(states.c.state.in_(("pending", "stale")), _in_run(states.c.entry_id))
        .group_by(states.c.state)
    )
    waiting: dict[str, int] = {name: int(n) for name, n in taken.all()}
    unmarked = await db.scalars(
        select(states.c.grade).where(states.c.state == "no_paper").distinct()
    )
    labels = sorted(
        {_label(grade) for grade in unmarked},
        key=lambda label: (_label_order(label), label),
    )

    rate = await page_rate(db, scorer)

    async def quote(name: State) -> Quote:
        pages = sheets.get(name, 0)
        everything = Estimate(entries=counts[name], sheets=pages, cost_usd=rate * pages)
        if counts[name] <= batch_size:
            return Quote(all=everything, next=everything, batches=1 if counts[name] else 0)
        # The next batch is the one `start` would take, so its pages are
        # counted rather than averaged: handwriting booklets differ in length.
        first = _batch(select(states.c.sheets), states, name, batch_size).subquery()
        n, pages_next = (
            await db.execute(select(func.count(), func.coalesce(func.sum(first.c.sheets), 0)))
        ).one()
        return Quote(
            all=everything,
            next=Estimate(
                entries=int(n),
                sheets=int(pages_next),
                cost_usd=rate * int(pages_next),
            ),
            batches=-(-counts[name] // batch_size),
        )

    return Overview(
        counts=counts,
        waiting=waiting,
        batch_size=batch_size,
        pending=await quote("pending"),
        stale=await quote("stale"),
        unmarked_classes=labels,
        provider=scorer.name,
        model=scorer.model,
        stand_in=scorer.name == "fake",
        cap_usd=settings.scoring_run_cap_usd,
        runs=await recent(db, evaluation_id),
        spent_usd=await spent(db, evaluation_id),
        to_mark=Estimate(
            entries=counts["pending"] + counts["stale"],
            sheets=sheets.get("pending", 0) + sheets.get("stale", 0),
            cost_usd=rate * (sheets.get("pending", 0) + sheets.get("stale", 0)),
        ),
        page_usd=rate,
    )


def _batch(statement: Select[Any], states: Any, state: str, size: int) -> Select[Any]:
    """The first `size` submissions in this state, oldest upload first."""
    return (
        statement.where(states.c.state == state)
        .order_by(states.c.created_at, states.c.entry_id)
        .limit(size)
    )


def _check_batch(size: int) -> None:
    if size not in BATCH_SIZES:
        sizes = ", ".join(str(n) for n in BATCH_SIZES)
        raise ProblemError(422, ErrorCode.UNPROCESSABLE, f"A batch is {sizes} submissions.")


#: Recent marks the quote learns the real cost of a page from.
RATE_SAMPLE = 200


async def page_rate(db: AsyncSession, scorer: ScorerProvider) -> Decimal:
    """What one page costs to mark, in US dollars.

    Measured, once there is something to measure: the average cost per page
    of this model's last `RATE_SAMPLE` marks, made with the same thinking
    setting, from the cost each reply recorded. Until then, the scorer's own
    estimate. So the first batch is quoted from the price sheet and every
    batch after it from the bill.
    """
    if scorer.name == "fake":
        return scorer.price_per_page
    cost = AiResult.raw_reply["_meta"]["cost_usd"].astext
    recent = (
        select((cost.cast(Numeric(14, 6)) / func.greatest(Entry.sheet_count, 1)).label("per_page"))
        .select_from(AiResult)
        .join(Entry, Entry.id == AiResult.entry_id)
        .where(AiResult.model == scorer.model, cost.is_not(None))
        .where(*_same_thinking(scorer))
        .order_by(AiResult.created_at.desc())
        .limit(RATE_SAMPLE)
        .subquery()
    )
    measured = await db.scalar(select(func.avg(recent.c.per_page)))
    return Decimal(measured) if measured else scorer.price_per_page


def _same_thinking(scorer: ScorerProvider) -> list[Any]:
    """Marks made with this scorer's thinking setting: it changes the bill."""
    thinking = getattr(scorer, "thinking", None)
    if thinking is None:
        return []
    return [AiResult.raw_reply["_meta"]["thinking"].astext == thinking]


def _label(grade: str) -> str:
    key = class_key(grade)
    return class_label(key) if key is not None else grade


def _label_order(label: str) -> int:
    for key in range(-3, 13):
        if class_label(key) == label:
            return key
    return 99


async def recent(db: AsyncSession, evaluation_id: uuid.UUID) -> list[RunState]:
    runs = (
        await db.scalars(
            select(ScoringRun)
            .where(
                ScoringRun.evaluation_id == evaluation_id,
                # A sheet marked from its row is on the bill, not in the list.
                ScoringRun.kind != RunKind.ONE.value,
            )
            .order_by(ScoringRun.created_at.desc())
            .limit(RUNS_SHOWN)
        )
    ).all()
    return [await _run_state(db, run) for run in runs]


async def get(db: AsyncSession, evaluation_id: uuid.UUID, run_id: uuid.UUID) -> RunState:
    return await _run_state(db, await _run(db, evaluation_id, run_id))


async def _run_state(db: AsyncSession, run: ScoringRun) -> RunState:
    started_by = (
        await db.scalar(select(User.name).where(User.id == run.started_by))
        if run.started_by
        else None
    )
    folder = (
        await db.scalar(select(Folder.name).where(Folder.id == run.folder_id))
        if run.folder_id
        else None
    )
    failures = []
    if run.failed:
        rows = await db.execute(
            select(ScoringRunItem.entry_id, Student.name, Student.reg_no, ScoringRunItem.error)
            .join(Entry, Entry.id == ScoringRunItem.entry_id)
            .join(Student, Student.id == Entry.student_id)
            .where(
                ScoringRunItem.run_id == run.id,
                ScoringRunItem.status == ItemStatus.FAILED.value,
            )
            .order_by(Student.name)
            .limit(FAILURES_SHOWN)
        )
        failures = [
            Failure(entry_id=e, student=n, reg_no=r, error=err or "") for e, n, r, err in rows.all()
        ]
    return RunState(run=run, started_by=started_by, folder=folder, failures=failures)


# ------------------------------------------------------------------- runs


async def start(
    db: AsyncSession,
    queue: TaskQueue,
    scorer: ScorerProvider,
    evaluation_id: uuid.UUID,
    *,
    kind: RunKind,
    folder_id: uuid.UUID | None,
    started_by: uuid.UUID | None,
    batch_size: int = DEFAULT_BATCH,
) -> RunState:
    _check_batch(batch_size)
    await _open_locked(db, evaluation_id)
    folder = await _folder(db, evaluation_id, folder_id)

    going = await db.scalar(
        select(ScoringRun.id).where(
            ScoringRun.evaluation_id == evaluation_id,
            ScoringRun.status == RunStatus.RUNNING.value,
        )
    )
    if going is not None:
        raise conflict("A run is already marking this contest. Wait for it, or stop it.")

    papers = await _papers_by_grade(db, evaluation_id)
    states = _states(evaluation_id, papers, folder).subquery()
    picked = (
        await db.execute(
            _batch(select(states.c.entry_id, states.c.sheets), states, kind.value, batch_size)
        )
    ).all()
    entry_ids = [row.entry_id for row in picked]
    pages = sum(int(row.sheets) for row in picked)
    if not entry_ids:
        what = "waiting to be marked" if kind is RunKind.PENDING else "to re-mark"
        raise conflict(f"There is nothing {what} here.")
    return await _begin(
        db,
        queue,
        scorer,
        evaluation_id,
        kind=kind,
        folder=folder,
        entry_ids=entry_ids,
        pages=pages,
        started_by=started_by,
    )


async def _begin(
    db: AsyncSession,
    queue: TaskQueue,
    scorer: ScorerProvider,
    evaluation_id: uuid.UUID,
    *,
    kind: RunKind,
    folder: Folder | None,
    entry_ids: list[uuid.UUID],
    pages: int,
    started_by: uuid.UUID | None,
) -> RunState:
    """Records the run and its list, and sets it going."""
    run = ScoringRun(
        evaluation_id=evaluation_id,
        folder_id=folder.id if folder else None,
        kind=kind.value,
        status=RunStatus.RUNNING.value,
        total=len(entry_ids),
        scored=0,
        failed=0,
        sheets=pages,
        quoted_usd=await page_rate(db, scorer) * pages,
        cost_usd=Decimal("0"),
        provider=scorer.name,
        model=scorer.model,
        started_by=started_by,
    )
    db.add(run)
    try:
        await db.flush()
    except IntegrityError as exc:
        # Two presses at once: the partial unique index lets one through.
        await db.rollback()
        raise conflict("A run is already marking this contest. Wait for it, or stop it.") from exc
    db.add_all(
        ScoringRunItem(run_id=run.id, entry_id=entry_id, status=ItemStatus.PENDING.value)
        for entry_id in entry_ids
    )
    audit.note(
        db,
        "run.started",
        evaluation_id=evaluation_id,
        target=folder.name if folder else None,
        kind=kind.value,
        submissions=run.total,
        sheets=pages,
        quoted_usd=run.quoted_usd,
        model=scorer.model,
    )
    await db.commit()
    log.info("scoring_run_started", run_id=str(run.id), kind=kind.value, total=run.total)

    await queue.enqueue("score_run", {"run_id": str(run.id), "step": 1}, key=_key(run.id, 1))
    await db.refresh(run)
    return await _run_state(db, run)


async def stop(
    db: AsyncSession, evaluation_id: uuid.UUID, run_id: uuid.UUID, *, by: str
) -> RunState:
    run = await _run(db, evaluation_id, run_id)
    stopped = await db.execute(
        update(ScoringRun)
        .where(ScoringRun.id == run.id, ScoringRun.status == RunStatus.RUNNING.value)
        .values(
            status=RunStatus.STOPPED.value,
            stop_reason=f"Stopped by {by}.",
            finished_at=datetime.now(UTC),
        )
    )
    if stopped.rowcount:  # type: ignore[attr-defined]
        audit.note(
            db,
            "run.stopped",
            evaluation_id=evaluation_id,
            marked=run.scored,
            of=run.total,
        )
    await db.commit()
    if stopped.rowcount:  # type: ignore[attr-defined]
        log.info("scoring_run_stopped", run_id=str(run.id))
    await db.refresh(run)
    return await _run_state(db, run)


def _key(run_id: uuid.UUID, step: int) -> str:
    return f"score_run:{run_id}:{step}"


@task("score_run")
async def score_run(session: AsyncSession, payload: dict[str, Any], settings: Settings) -> None:
    run_id = uuid.UUID(str(payload["run_id"]))
    step = int(payload.get("step", 1))
    run = await session.get(ScoringRun, run_id)
    if run is None or run.status != RunStatus.RUNNING.value:
        return

    try:
        # Through the module, so there is one place that decides where
        # pages are read from -- the reader's.
        store = intake.object_store_for(settings)
        scorer = build_scorer(settings)
    except Exception as exc:
        # Configuration, not a bad sheet: retrying will not fix it, and a
        # run left `running` would block every run after it.
        log.exception("scoring_run_setup_failed", run_id=str(run.id))
        run.status = RunStatus.STOPPED.value
        run.stop_reason = f"The scorer could not be set up ({type(exc).__name__}). Tell an admin."
        run.finished_at = datetime.now(UTC)
        await session.commit()
        return
    items = (
        await session.scalars(
            select(ScoringRunItem)
            .where(
                ScoringRunItem.run_id == run.id,
                ScoringRunItem.status == ItemStatus.PENDING.value,
            )
            .order_by(ScoringRunItem.id)
            .limit(settings.scoring_chunk)
        )
    ).all()

    # A person may have pressed Stop since the last chunk.
    await session.refresh(run, ["status"])
    if run.status != RunStatus.RUNNING.value:
        return
    rate = await page_rate(session, scorer)
    # A re-evaluation asks about sheets that already have marks, under the
    # strict instructions, and swaps the marks only when the new ones are in.
    strict = run.kind == RunKind.REVALUATE.value

    # 1. Read each sheet and its paper. Database work, one at a time.
    work: list[tuple[ScoringRunItem, scoring.Prepared, Decimal]] = []
    capped = False
    planned = Decimal("0")
    for item in items:
        sheets = int(
            await session.scalar(select(Entry.sheet_count).where(Entry.id == item.entry_id)) or 1
        )
        price = rate * sheets
        try:
            async with session.begin_nested():
                prepared = await scoring.prepare(session, store, item.entry_id, strict=strict)
        except scoring.CannotScore as exc:
            _failed(run, item, str(exc))
            continue
        except Exception as exc:
            log.exception("entry_prepare_failed", entry_id=str(item.entry_id))
            _failed(run, item, f"The sheet could not be read ({type(exc).__name__}). Try again.")
            continue
        if isinstance(prepared, scoring.Scored):
            # Already marked on this version: nothing to ask, nothing spent.
            _scored(run, item, prepared, price)
            continue
        # The spend cap, against the estimate, before anything is asked:
        # what is left over stays pending for the next run.
        if price and run.cost_usd + planned + price > settings.scoring_run_cap_usd:
            capped = True
            break
        planned += price
        work.append((item, prepared, price))
    await session.commit()

    # 2. Ask the scorer, several at once: this is the slow part, and it
    #    touches neither the session nor the database.
    gate = asyncio.Semaphore(settings.scoring_concurrency)

    async def ask(prepared: scoring.Prepared) -> dict[str, Any]:
        async with gate:
            return await scoring.ask(scorer, prepared)

    answers = await asyncio.gather(*(ask(p) for _, p, _ in work), return_exceptions=True)

    # 3. Keep the marks, one at a time, each committed on its own.
    for (item, prepared, price), answer in zip(work, answers, strict=True):
        if isinstance(answer, BaseException):
            if isinstance(answer, ScorerReplyInvalid):
                _failed(run, item, str(answer))
            else:
                # The model not answering: worth a stack trace in the log, and
                # a plain sentence on the screen.
                log.error(
                    "entry_score_failed",
                    entry_id=str(item.entry_id),
                    error=repr(answer),
                )
                _failed(
                    run, item, f"The scorer did not answer ({type(answer).__name__}). Try again."
                )
        elif strict and await _decided(session, item.entry_id):
            # Checked on Human check while it waited: replacing the marks
            # would take the person's decision with them.
            _failed(run, item, "Checked on Human check meanwhile, so its marks were kept.")
        else:
            try:
                async with session.begin_nested():
                    scored = await scoring.record(session, scorer, prepared, answer, replace=strict)
            except ScorerReplyInvalid as exc:
                _failed(run, item, str(exc))
            else:
                _scored(run, item, scored, price)
        await session.commit()

    if capped:
        await session.execute(
            update(ScoringRun)
            .where(ScoringRun.id == run.id, ScoringRun.status == RunStatus.RUNNING.value)
            .values(
                status=RunStatus.STOPPED.value,
                stop_reason=(
                    f"Stopped at the spend cap of ${settings.scoring_run_cap_usd}. "
                    "Start another run to carry on."
                ),
                finished_at=datetime.now(UTC),
            )
        )
        await session.commit()
        log.warning("scoring_run_capped", run_id=str(run.id), cost=str(run.cost_usd))
        return

    await session.refresh(run, ["status"])
    if run.status != RunStatus.RUNNING.value:
        return

    left = await session.scalar(
        select(func.count())
        .select_from(ScoringRunItem)
        .where(
            ScoringRunItem.run_id == run.id,
            ScoringRunItem.status == ItemStatus.PENDING.value,
        )
    )
    if left:
        queue = build_queue(settings, session)
        await queue.enqueue(
            "score_run", {"run_id": str(run.id), "step": step + 1}, key=_key(run.id, step + 1)
        )
        return

    await session.execute(
        update(ScoringRun)
        .where(ScoringRun.id == run.id, ScoringRun.status == RunStatus.RUNNING.value)
        .values(status=RunStatus.DONE.value, finished_at=datetime.now(UTC))
    )
    await session.commit()
    log.info("scoring_run_done", run_id=str(run.id), scored=run.scored, failed=run.failed)


def _scored(run: ScoringRun, item: ScoringRunItem, scored: scoring.Scored, price: Decimal) -> None:
    item.status = ItemStatus.SCORED.value
    item.error = None
    run.scored += 1
    if scored.new:
        # What the model said the sheet cost, or else the estimate.
        run.cost_usd += scored.cost if scored.cost is not None else price


async def _decided(db: AsyncSession, entry_id: uuid.UUID) -> bool:
    found = await db.scalar(select(MarkReview.id).where(MarkReview.entry_id == entry_id).limit(1))
    return found is not None


def _failed(run: ScoringRun, item: ScoringRunItem, reason: str) -> None:
    item.status = ItemStatus.FAILED.value
    item.error = reason[:500]
    run.failed += 1


# --------------------------------------------------------- one submission


async def evaluate_one(
    db: AsyncSession,
    store: ObjectStore,
    scorer: ScorerProvider,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    *,
    started_by: uuid.UUID | None = None,
) -> scoring.Scored:
    """Marks one submission now, from "Check a student"."""
    await _open_locked(db, evaluation_id)
    entry = await db.scalar(
        select(Entry).where(Entry.id == entry_id, Entry.evaluation_id == evaluation_id)
    )
    if entry is None:
        raise not_found("That submission")
    others = await db.scalar(
        select(func.count()).select_from(Entry).where(Entry.student_id == entry.student_id)
    )
    if (others or 0) > 1:
        raise conflict(
            "This student has more than one submission. Keep one in Entries, then mark it."
        )
    try:
        scored = await scoring.score_entry(db, store, scorer, entry.id)
    except scoring.CannotScore as exc:
        raise conflict(str(exc)) from exc
    except ScorerReplyInvalid as exc:
        raise conflict(f"The scorer's answer could not be used: {exc}") from exc
    if scored.new:
        await _one_off(db, scorer, evaluation_id, entry, scored, started_by)
    await db.commit()
    return scored


async def _one_off(
    db: AsyncSession,
    scorer: ScorerProvider,
    evaluation_id: uuid.UUID,
    entry: Entry,
    scored: scoring.Scored,
    started_by: uuid.UUID | None,
) -> None:
    """A sheet marked from its row, kept as a finished run of one: the bill."""
    price = await page_rate(db, scorer) * max(entry.sheet_count, 1)
    now = datetime.now(UTC)
    db.add(
        ScoringRun(
            evaluation_id=evaluation_id,
            kind=RunKind.ONE.value,
            status=RunStatus.DONE.value,
            total=1,
            scored=1,
            failed=0,
            sheets=max(entry.sheet_count, 1),
            quoted_usd=price,
            cost_usd=scored.cost if scored.cost is not None else price,
            provider=scorer.name,
            model=scorer.model,
            started_by=started_by,
            finished_at=now,
        )
    )


# ---------------------------------------------------------- re-evaluation


async def _open_to_change(
    db: AsyncSession, evaluation_id: uuid.UUID, entry_ids: list[uuid.UUID], *, at_most: str
) -> list[Any]:
    """The submissions, by name, once it is safe to touch their marks.

    Refused while a run is going (it may be marking them), and for any a
    person has decided on in Human check: their marks are that decision's.
    """
    wanted = set(entry_ids)
    if len(wanted) > MAX_REMOVE:
        raise ProblemError(422, ErrorCode.VALIDATION_FAILED, at_most)
    going = await db.scalar(
        select(ScoringRun.id).where(
            ScoringRun.evaluation_id == evaluation_id,
            ScoringRun.status == RunStatus.RUNNING.value,
        )
    )
    if going is not None:
        raise conflict("A run is marking this contest. Wait for it, or stop it, first.")

    found = (
        await db.execute(
            select(Entry.id, Entry.sheet_count, Student.name, Student.reg_no)
            .join(Student, Student.id == Entry.student_id)
            .where(Entry.evaluation_id == evaluation_id, Entry.id.in_(wanted))
            .order_by(Student.name, Student.reg_no)
        )
    ).all()
    if len(found) != len(wanted):
        raise not_found("One of those submissions")

    reviewed = set(
        await db.scalars(select(MarkReview.entry_id).where(MarkReview.entry_id.in_(wanted)))
    )
    decided = [row.name for row in found if row.id in reviewed]
    if decided:
        raise conflict(
            f"{_names(decided)} {'was' if len(decided) == 1 else 'were'} checked on Human check, "
            "so the marks stay. Change them there instead."
        )
    return list(found)


def _names(names: list[str]) -> str:
    shown = ", ".join(names[:3])
    return f"{shown} and {len(names) - 3} more" if len(names) > 3 else shown


async def _all_marked(db: AsyncSession, found: list[Any]) -> None:
    marked = set(
        await db.scalars(
            select(AiResult.entry_id).where(AiResult.entry_id.in_([row.id for row in found]))
        )
    )
    unmarked = [row.name for row in found if row.id not in marked]
    if unmarked:
        raise conflict(
            f"{_names(unmarked)} {'is' if len(unmarked) == 1 else 'are'} not marked yet. "
            "Evaluate marks them the first time; re-evaluate is for marks already given."
        )


async def revaluate(
    db: AsyncSession,
    queue: TaskQueue,
    scorer: ScorerProvider,
    evaluation_id: uuid.UUID,
    entry_ids: list[uuid.UUID],
    *,
    started_by: uuid.UUID | None,
) -> RunState:
    """Marks these again, strictly, as a run.

    Each keeps its marks until its new ones arrive: a sheet the AI cannot
    answer for, or a run stopped half way, leaves the old marks standing.
    """
    await _open_locked(db, evaluation_id)
    found = await _open_to_change(
        db,
        evaluation_id,
        entry_ids,
        at_most=f"Re-evaluate at most {MAX_REMOVE} submissions at a time.",
    )
    await _all_marked(db, found)
    audit.note(
        db,
        "marks.revaluated",
        evaluation_id=evaluation_id,
        target=f"{found[0].name} ({found[0].reg_no})" if len(found) == 1 else None,
        submissions=len(found),
        students=[f"{row.name} ({row.reg_no})" for row in found[:50]],
    )
    return await _begin(
        db,
        queue,
        scorer,
        evaluation_id,
        kind=RunKind.REVALUATE,
        folder=None,
        entry_ids=[row.id for row in found],
        pages=sum(max(int(row.sheet_count), 1) for row in found),
        started_by=started_by,
    )


async def revaluate_one(
    db: AsyncSession,
    store: ObjectStore,
    scorer: ScorerProvider,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    *,
    started_by: uuid.UUID | None,
) -> scoring.Scored:
    """Marks one submission again now, strictly, from its row."""
    await _open_locked(db, evaluation_id)
    found = await _open_to_change(
        db, evaluation_id, [entry_id], at_most="Re-evaluate one submission at a time."
    )
    await _all_marked(db, found)
    entry = await db.get(Entry, entry_id)
    assert entry is not None
    try:
        scored = await scoring.score_entry(db, store, scorer, entry_id, strict=True)
    except scoring.CannotScore as exc:
        raise conflict(str(exc)) from exc
    except ScorerReplyInvalid as exc:
        raise conflict(f"The scorer's answer could not be used: {exc}") from exc
    await _one_off(db, scorer, evaluation_id, entry, scored, started_by)
    audit.note(
        db,
        "marks.revaluated",
        evaluation_id=evaluation_id,
        target=f"{found[0].name} ({found[0].reg_no})",
        submissions=1,
        total=str(scored.result.total),
    )
    await db.commit()
    return scored


# ------------------------------------------------------- check a student


@dataclass(frozen=True)
class EntryRow:
    entry_id: uuid.UUID
    student: str
    reg_no: str
    class_label: str
    school: str
    sheets: int
    state: Shown
    paper: str | None
    out_of: int | None
    total: Decimal | None
    flags: list[str]
    marked_version: int | None
    #: Someone decided on its marks on Human check, so Remove refuses it.
    checked: bool
    #: The latest decision on Human check: accepted, changed, flagged or confirmed.
    decision: str | None = None


@dataclass(frozen=True)
class Section:
    rubric_id: uuid.UUID
    name: str


@dataclass(frozen=True)
class EntryOptions:
    """What the filters on "Check a student" can be set to."""

    sections: list[Section]
    regions: list[str]
    schools: list[str]
    #: "" last when some students have no coordinator.
    coordinators: list[str] = field(default_factory=list)


async def entry_options(db: AsyncSession, evaluation_id: uuid.UUID) -> EntryOptions:
    await _contest(db, evaluation_id)
    papers = await _papers_by_grade(db, evaluation_id)
    seen: dict[uuid.UUID, str] = {}
    for paper in papers.values():
        seen.setdefault(paper.rubric_id, paper.name)
    rows = (
        await db.execute(
            select(Student.state, Student.school, Student.coordinator)
            .join(Entry, Entry.student_id == Student.id)
            .where(Entry.evaluation_id == evaluation_id)
            .distinct()
        )
    ).all()
    return EntryOptions(
        sections=[
            Section(rubric_id=key, name=name)
            for key, name in sorted(seen.items(), key=lambda item: item[1])
        ],
        regions=sorted({row.state for row in rows if row.state}),
        schools=sorted({row.school for row in rows if row.school}),
        coordinators=sorted({row.coordinator for row in rows if row.coordinator})
        + ([""] if any(not row.coordinator for row in rows) else []),
    )


#: The states in the order a sheet goes through them, then the two that
#: need a person first: what sorting by "State" means on the page.
_STATE_ORDER: tuple[Shown, ...] = ("pending", "waiting", "stale", "scored", "no_paper", "duplicate")


def _state_rank(shown: Any) -> Any:
    return case(*[(shown == s, i) for i, s in enumerate(_STATE_ORDER)], else_=len(_STATE_ORDER))


_ORDER: dict[str, Any] = {
    "name": lambda inner: [Student.name, Student.reg_no],
    "name_desc": lambda inner: [Student.name.desc(), Student.reg_no.desc()],
    "marks_desc": lambda inner: [inner.c.marks.desc().nulls_last(), Student.name],
    "marks_asc": lambda inner: [inner.c.marks.asc().nulls_last(), Student.name],
    # A section is a set of classes, so class order is section order.
    "section": lambda inner: [classes.order(Student.grade), Student.name],
    "section_desc": lambda inner: [classes.order(Student.grade).desc(), Student.name],
    "state": lambda inner: [_state_rank(inner.c.shown), Student.name],
    "state_desc": lambda inner: [_state_rank(inner.c.shown).desc(), Student.name],
}


async def entries(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    *,
    q: str | None = None,
    state: Shown | None = None,
    folder_id: uuid.UUID | None = None,
    section: uuid.UUID | None = None,
    region: str | None = None,
    school: str | None = None,
    coordinator: str | None = None,
    sort: Sort = "name",
    page: int = 1,
    page_size: int = PAGE_SIZE,
) -> tuple[list[EntryRow], int]:
    await _contest(db, evaluation_id)
    folder = await _folder(db, evaluation_id, folder_id)
    papers = await _papers_by_grade(db, evaluation_id)
    states = _states(evaluation_id, papers, folder).subquery()

    shown = case(
        (
            and_(states.c.state.in_(("pending", "stale")), _in_run(states.c.entry_id)),
            literal("waiting"),
        ),
        else_=states.c.state,
    ).label("shown")
    # The total on the current version: what the marks column sorts by.
    marks = (
        select(func.max(AiResult.total))
        .where(
            AiResult.entry_id == states.c.entry_id,
            AiResult.rubric_version_id == states.c.version_id,
        )
        .scalar_subquery()
        .label("marks")
    )
    inner = select(states, shown, marks).subquery()
    statement = select(inner, Student).join(Student, Student.id == inner.c.student_id)
    if state is not None:
        statement = statement.where(inner.c.shown == state)
    if section is not None:
        grades = [grade for grade, paper in papers.items() if paper.rubric_id == section]
        statement = statement.where(Student.grade.in_(grades))
    if region:
        statement = statement.where(Student.state == region)
    if school:
        statement = statement.where(Student.school == school)
    if coordinator is not None:
        statement = statement.where(by_coordinator(Student.coordinator, coordinator))
    if q and q.strip():
        needle = f"%{q.strip()}%"
        statement = statement.where(
            or_(
                Student.name.ilike(needle),
                Student.reg_no.ilike(needle),
                Student.school.ilike(needle),
            )
        )
    total = int(await db.scalar(select(func.count()).select_from(statement.subquery())) or 0)
    rows = (
        await db.execute(
            statement.order_by(*_ORDER[sort](inner), inner.c.entry_id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()

    ids = [row.entry_id for row in rows]
    results: dict[uuid.UUID, list[tuple[AiResult, int]]] = {}
    decided: dict[uuid.UUID, str] = {}
    if ids:
        found = await db.execute(
            select(AiResult, RubricVersion.version)
            .join(RubricVersion, RubricVersion.id == AiResult.rubric_version_id)
            .where(AiResult.entry_id.in_(ids))
            .order_by(AiResult.created_at.desc())
        )
        for result, version in found.all():
            results.setdefault(result.entry_id, []).append((result, version))
        # In decision order, so the latest one is what is left.
        for entry_id, action in await db.execute(
            select(MarkReview.entry_id, MarkReview.action)
            .where(MarkReview.entry_id.in_(ids))
            .order_by(MarkReview.seq)
        ):
            decided[entry_id] = action

    out = []
    for row in rows:
        student: Student = row.Student
        paper = papers.get(student.grade)
        mine = results.get(row.entry_id, [])
        # The marks on the current version, or else the newest there are.
        chosen = next(
            (pair for pair in mine if paper and pair[0].rubric_version_id == paper.version_id),
            mine[0] if mine else None,
        )
        out.append(
            EntryRow(
                entry_id=row.entry_id,
                student=student.name,
                reg_no=student.reg_no,
                class_label=student.class_label,
                school=student.school,
                sheets=int(row.sheets),
                state=row.shown,
                paper=paper.name if paper else None,
                out_of=paper.out_of if paper else None,
                total=chosen[0].total if chosen else None,
                flags=list(chosen[0].flags) if chosen else [],
                marked_version=chosen[1] if chosen else None,
                checked=row.entry_id in decided,
                decision=decided.get(row.entry_id),
            )
        )
    return out, total


async def remove_marks(
    db: AsyncSession, evaluation_id: uuid.UUID, entry_ids: list[uuid.UUID]
) -> int:
    """Deletes the AI's marks on these submissions, so they are pending again.

    Refused while a run is going (it may be marking them), and for any a
    person has decided on in Human check: removing the marks would take the
    decision with them, so that is put right there instead.
    """
    await _open_locked(db, evaluation_id)
    wanted = set(entry_ids)
    if not wanted:
        return 0
    found = await _open_to_change(
        db,
        evaluation_id,
        entry_ids,
        at_most=f"Remove the marks of at most {MAX_REMOVE} submissions at a time.",
    )

    has_marks = set(
        await db.scalars(select(AiResult.entry_id).where(AiResult.entry_id.in_(wanted)))
    )
    marked = [row for row in found if row.id in has_marks]
    if not marked:
        return 0
    await db.execute(delete(AiResult).where(AiResult.entry_id.in_(has_marks)))
    audit.note(
        db,
        "marks.removed",
        evaluation_id=evaluation_id,
        target=f"{marked[0].name} ({marked[0].reg_no})" if len(marked) == 1 else None,
        submissions=len(marked),
        students=[f"{row.name} ({row.reg_no})" for row in marked[:50]],
    )
    await db.commit()
    log.info("marks_removed", evaluation_id=str(evaluation_id), count=len(marked))
    return len(marked)


# ---------------------------------------------------------------- helpers


def by_coordinator(column: Any, coordinator: str) -> Any:
    """The filter for one coordinator's students; "" is those with none."""
    return column.is_(None) if coordinator == "" else column == coordinator


async def _contest(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await db.get(Evaluation, evaluation_id)
    if evaluation is None:
        raise not_found("That contest")
    return evaluation


async def _open_locked(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await db.scalar(
        select(Evaluation).where(Evaluation.id == evaluation_id).with_for_update()
    )
    if evaluation is None:
        raise not_found("That contest")
    if evaluation.status != EvaluationStatus.OPEN.value:
        raise conflict(f"{evaluation.name} is {evaluation.status}. Reopen it to mark sheets.")
    return evaluation


async def _folder(
    db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID | None
) -> Folder | None:
    if folder_id is None:
        return None
    folder = await db.scalar(
        select(Folder).where(Folder.id == folder_id, Folder.evaluation_id == evaluation_id)
    )
    if folder is None:
        raise not_found("That folder")
    return folder


async def _run(db: AsyncSession, evaluation_id: uuid.UUID, run_id: uuid.UUID) -> ScoringRun:
    run = await db.scalar(
        select(ScoringRun).where(ScoringRun.id == run_id, ScoringRun.evaluation_id == evaluation_id)
    )
    if run is None:
        raise not_found("That run")
    return run


__all__ = [
    "BATCH_SIZES",
    "DEFAULT_BATCH",
    "MAX_REMOVE",
    "PAGE_SIZES",
    "STATES",
    "EntryOptions",
    "EntryRow",
    "Estimate",
    "Failure",
    "Overview",
    "Quote",
    "RunState",
    "Section",
    "Shown",
    "Sort",
    "State",
    "entries",
    "entry_options",
    "evaluate_one",
    "get",
    "overview",
    "page_rate",
    "recent",
    "remove_marks",
    "score_run",
    "start",
    "stop",
]
