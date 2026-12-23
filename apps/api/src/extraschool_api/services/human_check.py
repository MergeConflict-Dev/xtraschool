"""The human check: a person looks at the marks that matter most (PT-024).

The AI marks every sheet; a person cannot. So a contest has a **rule** for
which marked submissions a person must look at -- the *slice*:

* the **top N** of each class (or each state, or the whole contest), ranked
  by the AI's marks as a share of the paper's total, with ties sharing a
  rank (SQL ``RANK``) so the tenth and eleventh with the same marks are
  both in or both out. Prizes go to the top, so that is where a wrong mark
  costs most;
* everything the AI **flagged** (blank, off theme, incomplete, poor scan);
* a random **sample** of the rest -- the same sheets every time, picked from
  a hash of the submission's id, so the slice does not shift between two
  page loads.

For each one a person **accepts** the AI's marks, **changes** them (saying
why), or **flags** it for the organiser. *Accept all* accepts the AI's marks
on what is left in the slice that the AI did not flag; *Confirm AI marks*
does the same for everything outside it, so the results can say of every
mark whether a person saw it. Each of those presses is one decision in the
history (`bulk_id`), not thousands.

What a submission's state is, and where it ranks, is worked out from the
marks and the decisions every time rather than stored, the same as the
Evaluate step: it cannot disagree with them. Only *scored* submissions --
marked on their paper's current version -- are in the check; a decision
belongs to the marking it was made about, so a sheet marked again on a new
paper version comes back to be checked.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

import structlog
from sqlalchemy import (
    Select,
    Text,
    Uuid,
    and_,
    case,
    cast,
    false,
    func,
    insert,
    literal,
    or_,
    select,
)
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, conflict, not_found
from extraschool_api.models.folder import Folder
from extraschool_api.models.intake import Entry
from extraschool_api.models.review import (
    DEFAULT_SAMPLE_PCT,
    DEFAULT_TOP_N,
    MAX_TOP_N,
    HumanCheckRule,
    MarkReview,
    ReviewAction,
    TopScope,
)
from extraschool_api.models.rubric import AiResult, Rubric, RubricVersion
from extraschool_api.models.scoring_run import ScoringRunItem
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.services import audit, runs
from extraschool_api.services.rubrics import class_key, class_label
from extraschool_core.handwriting import round3, total

log = structlog.get_logger(__name__)

Status = Literal["to_check", "checked", "flagged", "confirmed", "outside"]
Show = Literal["to_check", "flagged", "checked", "all"]
Why = Literal["top", "ai_flag", "sample"]
Sort = Literal["score", "name", "school"]

PAGE_SIZE = 24
MAX_REASON = 500

_CHECKED = (ReviewAction.ACCEPTED.value, ReviewAction.CHANGED.value)
#: Decisions that keep a submission in the queue even when the rule no
#: longer picks it: somebody looked at it.
_LOOKED_AT = (*_CHECKED, ReviewAction.FLAGGED.value)


def _unprocessable(detail: str) -> ProblemError:
    return ProblemError(422, ErrorCode.UNPROCESSABLE, detail)


# -------------------------------------------------------------------- rule


async def rule(db: AsyncSession, evaluation_id: uuid.UUID) -> HumanCheckRule:
    """The contest's rule, or the default one if nobody has set it."""
    found = await db.get(HumanCheckRule, evaluation_id)
    if found is not None:
        return found
    return HumanCheckRule(
        evaluation_id=evaluation_id,
        top_n=DEFAULT_TOP_N,
        top_scope=TopScope.CLASS.value,
        include_flagged=True,
        sample_pct=DEFAULT_SAMPLE_PCT,
    )


async def set_rule(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    *,
    top_n: int,
    top_scope: TopScope,
    include_flagged: bool,
    sample_pct: int,
    by: uuid.UUID | None,
) -> HumanCheckRule:
    await runs._open_locked(db, evaluation_id)
    if not 0 <= top_n <= MAX_TOP_N:
        raise _unprocessable(f"The top is between 0 and {MAX_TOP_N}.")
    if not 0 <= sample_pct <= 100:
        raise _unprocessable("The sample is between 0 and 100 per cent.")
    found = await db.get(HumanCheckRule, evaluation_id)
    if found is None:
        found = HumanCheckRule(evaluation_id=evaluation_id)
        db.add(found)
    found.top_n = top_n
    found.top_scope = top_scope.value
    found.include_flagged = include_flagged
    found.sample_pct = sample_pct
    found.updated_by = by
    audit.note(
        db,
        "check_rule.changed",
        evaluation_id=evaluation_id,
        top_n=top_n,
        within=top_scope.value,
        include_flagged=include_flagged,
        sample_pct=sample_pct,
    )
    await db.commit()
    log.info("human_check_rule_set", evaluation_id=str(evaluation_id), top_n=top_n)
    return found


# ------------------------------------------------------------------- slice


def latest_decisions(evaluation_id: uuid.UUID) -> Any:
    """The decision in force on each AI marking: its newest review."""
    return (
        select(
            MarkReview.ai_result_id,
            MarkReview.action.label("action"),
            MarkReview.marks.label("human_marks"),
            MarkReview.total.label("human_total"),
            MarkReview.by_id.label("decided_by"),
        )
        .where(MarkReview.evaluation_id == evaluation_id)
        .ext(distinct_on(MarkReview.ai_result_id))
        .order_by(MarkReview.ai_result_id, MarkReview.seq.desc())
        .subquery()
    )


async def _marked(db: AsyncSession, evaluation_id: uuid.UUID, the_rule: HumanCheckRule) -> Any:
    """Every scored submission: its AI marks, rank, why it is checked, and state."""
    papers = await runs._papers_by_grade(db, evaluation_id)
    states = runs._states(evaluation_id, papers, None).subquery()

    latest = latest_decisions(evaluation_id)

    out_of: Any
    klass: Any
    if papers:
        out_of = case(*[(states.c.grade == g, p.out_of) for g, p in papers.items()], else_=None)
        klass = case(*[(states.c.grade == g, class_key(g)) for g in papers], else_=None)
    else:
        out_of, klass = literal(1), literal(0)
    share = AiResult.total / func.nullif(out_of, 0)
    partition: Any = {
        TopScope.CLASS.value: klass,
        TopScope.STATE.value: Student.state,
        TopScope.OVERALL.value: literal(1),
    }[the_rule.top_scope]

    inner = (
        select(
            states.c.entry_id,
            states.c.sheets,
            Entry.folder_id,
            Student.name,
            Student.reg_no,
            Student.class_label,
            Student.school,
            Student.state.label("region"),
            Student.coordinator,
            klass.label("class_key"),
            AiResult.id.label("ai_result_id"),
            AiResult.total.label("ai_total"),
            AiResult.flags.label("ai_flags"),
            out_of.label("out_of"),
            share.label("share"),
            func.rank().over(partition_by=partition, order_by=share.desc()).label("rank"),
            (func.jsonb_array_length(AiResult.flags) > 0).label("ai_flagged"),
            (
                (func.abs(func.hashtext(cast(states.c.entry_id, Text))) % 100) < the_rule.sample_pct
            ).label("sample"),
            latest.c.action,
            latest.c.human_total,
        )
        .select_from(states)
        .join(
            AiResult,
            and_(
                AiResult.entry_id == states.c.entry_id,
                AiResult.rubric_version_id == states.c.version_id,
            ),
        )
        .join(Student, Student.id == states.c.student_id)
        .join(Entry, Entry.id == states.c.entry_id)
        .outerjoin(latest, latest.c.ai_result_id == AiResult.id)
        .where(states.c.state == "scored")
        .subquery()
    )

    top: Any = inner.c.rank <= the_rule.top_n if the_rule.top_n > 0 else false()
    flagged: Any = inner.c.ai_flagged if the_rule.include_flagged else false()
    in_check = or_(top, flagged, inner.c.sample)
    status = case(
        (inner.c.action.in_(_CHECKED), "checked"),
        (inner.c.action == ReviewAction.FLAGGED.value, "flagged"),
        (inner.c.action == ReviewAction.CONFIRMED.value, "confirmed"),
        (in_check, "to_check"),
        else_="outside",
    )
    return select(
        inner,
        top.label("top"),
        flagged.label("ai_flag"),
        in_check.label("in_check"),
        status.label("status"),
    ).subquery()


def _in_folder(statement: Select[Any], marked: Any, folder: Folder | None) -> Select[Any]:
    if folder is None:
        return statement
    return statement.join(Folder, Folder.id == marked.c.folder_id).where(
        Folder.path.startswith(folder.path)
    )


# ----------------------------------------------------------------- summary


@dataclass(frozen=True)
class Summary:
    #: Marked on the current paper version: what the check is drawn from.
    marked: int
    #: Not marked yet (waiting, or to re-mark): not in the check until they are.
    not_marked: int
    in_check: int
    to_check: int
    checked: int
    flagged: int
    #: Outside the check and confirmed in bulk.
    confirmed: int
    #: Outside the check and not confirmed yet.
    outside: int
    #: Why sheets are in the check. One sheet can be in for several reasons.
    top: int
    ai_flagged: int
    sample: int
    #: What *Accept all* would accept: left to check, and not flagged by the AI.
    acceptable: int


async def summary(
    db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID | None = None
) -> tuple[HumanCheckRule, Summary]:
    await runs._contest(db, evaluation_id)
    folder = await runs._folder(db, evaluation_id, folder_id)
    the_rule = await rule(db, evaluation_id)
    marked = await _marked(db, evaluation_id, the_rule)

    by_status: dict[str, int] = {}
    for name, n in (
        await db.execute(
            _in_folder(select(marked.c.status, func.count()), marked, folder).group_by(
                marked.c.status
            )
        )
    ).all():
        by_status[name] = int(n)
    top, ai_flagged, sample, in_check, acceptable = (
        await db.execute(
            _in_folder(
                select(
                    func.count().filter(marked.c.top),
                    func.count().filter(marked.c.ai_flag),
                    func.count().filter(marked.c.sample),
                    func.count().filter(marked.c.in_check),
                    func.count().filter(and_(marked.c.status == "to_check", ~marked.c.ai_flagged)),
                ),
                marked,
                folder,
            )
        )
    ).one()

    papers = await runs._papers_by_grade(db, evaluation_id)
    states = runs._states(evaluation_id, papers, folder).subquery()
    not_marked = int(
        await db.scalar(select(func.count()).where(states.c.state.in_(("pending", "stale")))) or 0
    )
    return the_rule, Summary(
        marked=sum(by_status.values()),
        not_marked=not_marked,
        in_check=int(in_check),
        to_check=by_status.get("to_check", 0),
        checked=by_status.get("checked", 0),
        flagged=by_status.get("flagged", 0),
        confirmed=by_status.get("confirmed", 0),
        outside=by_status.get("outside", 0),
        top=int(top),
        ai_flagged=int(ai_flagged),
        sample=int(sample),
        acceptable=int(acceptable),
    )


# ------------------------------------------------------------------- queue


@dataclass(frozen=True)
class Card:
    entry_id: uuid.UUID
    student: str
    reg_no: str
    class_label: str
    school: str
    state: str
    sheets: int
    ai_total: Decimal
    #: A person's total when they changed the marks; else the AI's.
    final_total: Decimal
    out_of: int
    rank: int
    #: What the rank is within: "Class I", "TAMIL NADU" or "the contest".
    rank_in: str
    why: list[Why]
    ai_flags: list[str]
    status: Status


def _card(row: Any, scope: str) -> Card:
    why: list[Why] = []
    if row.top:
        why.append("top")
    if row.ai_flag:
        why.append("ai_flag")
    if row.sample:
        why.append("sample")
    rank_in = {
        TopScope.CLASS.value: class_label(row.class_key) if row.class_key is not None else "",
        TopScope.STATE.value: row.region,
        TopScope.OVERALL.value: "the contest",
    }[scope]
    changed = row.action == ReviewAction.CHANGED.value and row.human_total is not None
    return Card(
        entry_id=row.entry_id,
        student=row.name,
        reg_no=row.reg_no,
        class_label=row.class_label,
        school=row.school,
        state=row.region,
        sheets=int(row.sheets),
        ai_total=row.ai_total,
        final_total=row.human_total if changed else row.ai_total,
        out_of=int(row.out_of),
        rank=int(row.rank),
        rank_in=rank_in,
        why=why,
        ai_flags=list(row.ai_flags or []),
        status=row.status,
    )


async def queue(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    *,
    show: Show = "to_check",
    why: Why | None = None,
    q: str | None = None,
    sort: Sort = "score",
    folder_id: uuid.UUID | None = None,
    run_id: uuid.UUID | None = None,
    coordinator: str | None = None,
    page: int = 1,
    page_size: int = PAGE_SIZE,
) -> tuple[list[Card], int]:
    await runs._contest(db, evaluation_id)
    folder = await runs._folder(db, evaluation_id, folder_id)
    the_rule = await rule(db, evaluation_id)
    marked = await _marked(db, evaluation_id, the_rule)

    statement = _in_folder(select(marked), marked, folder).where(
        or_(marked.c.in_check, marked.c.action.in_(_LOOKED_AT))
    )
    if run_id is not None:
        # One batch: the check's picks among what that run marked.
        await runs._run(db, evaluation_id, run_id)
        statement = statement.where(
            marked.c.entry_id.in_(
                select(ScoringRunItem.entry_id).where(ScoringRunItem.run_id == run_id)
            )
        )
    if show != "all":
        statement = statement.where(marked.c.status == show)
    if coordinator is not None:
        statement = statement.where(runs.by_coordinator(marked.c.coordinator, coordinator))
    if why is not None:
        statement = statement.where(
            {"top": marked.c.top, "ai_flag": marked.c.ai_flag, "sample": marked.c.sample}[why]
        )
    if q and q.strip():
        needle = f"%{q.strip()}%"
        statement = statement.where(
            or_(
                marked.c.name.ilike(needle),
                marked.c.reg_no.ilike(needle),
                marked.c.school.ilike(needle),
            )
        )
    order: list[Any] = {
        "score": [marked.c.share.desc(), marked.c.name],
        "name": [marked.c.name, marked.c.reg_no],
        "school": [marked.c.school, marked.c.name],
    }[sort]
    count = int(await db.scalar(select(func.count()).select_from(statement.subquery())) or 0)
    rows = (
        await db.execute(
            statement.order_by(*order, marked.c.entry_id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()
    return [_card(row, the_rule.top_scope) for row in rows], count


# ------------------------------------------------------------------ detail


@dataclass(frozen=True)
class Criterion:
    key: str
    name: str
    max: int
    guide: str
    ai_mark: Decimal
    ai_reason: str
    #: What counts now: a person's mark when they changed it, else the AI's.
    final_mark: Decimal


@dataclass(frozen=True)
class HistoryLine:
    action: str
    total: Decimal | None
    reason: str | None
    by: str | None
    at: datetime
    #: The paper version the marks decided on were made on.
    version: int
    #: True when it was one press of *Accept all* or *Confirm AI marks*.
    bulk: bool


@dataclass
class Detail:
    card: Card
    ai_result_id: uuid.UUID
    paper: str
    version: int
    provider: str
    model: str
    note: str | None
    confidence: float | None
    criteria: list[Criterion]
    #: The reason given with the decision in force, if any.
    reason: str | None
    history: list[HistoryLine] = field(default_factory=list)


async def detail(db: AsyncSession, evaluation_id: uuid.UUID, entry_id: uuid.UUID) -> Detail:
    await runs._contest(db, evaluation_id)
    the_rule = await rule(db, evaluation_id)
    row = await _row(db, evaluation_id, entry_id, the_rule)
    result = await db.get(AiResult, row.ai_result_id)
    assert result is not None
    version = await db.get(RubricVersion, result.rubric_version_id)
    assert version is not None
    rubric = await db.get(Rubric, version.rubric_id)
    assert rubric is not None

    decision = await db.scalar(
        select(MarkReview)
        .where(MarkReview.ai_result_id == result.id)
        .order_by(MarkReview.seq.desc())
        .limit(1)
    )
    changed = (
        decision.marks
        if decision is not None and decision.action == ReviewAction.CHANGED.value
        else None
    )
    criteria = []
    for c in version.criteria:
        given = result.marks.get(c["key"], {})
        ai_mark = Decimal(str(given.get("mark", "0")))
        criteria.append(
            Criterion(
                key=c["key"],
                name=c["name"],
                max=int(c["max"]),
                guide=c.get("guide", ""),
                ai_mark=ai_mark,
                ai_reason=given.get("reason", ""),
                final_mark=Decimal(changed[c["key"]]) if changed else ai_mark,
            )
        )

    lines = (
        await db.execute(
            select(MarkReview, User.name, RubricVersion.version)
            .join(AiResult, AiResult.id == MarkReview.ai_result_id)
            .join(RubricVersion, RubricVersion.id == AiResult.rubric_version_id)
            .outerjoin(User, User.id == MarkReview.by_id)
            .where(MarkReview.entry_id == entry_id)
            .order_by(MarkReview.seq.desc())
        )
    ).all()
    confidence = result.raw_reply.get("confidence") if isinstance(result.raw_reply, dict) else None
    return Detail(
        card=_card(row, the_rule.top_scope),
        ai_result_id=result.id,
        paper=rubric.name,
        version=version.version,
        provider=result.provider,
        model=result.model,
        note=result.note,
        confidence=float(confidence) if isinstance(confidence, int | float) else None,
        criteria=criteria,
        reason=decision.reason if decision is not None else None,
        history=[
            HistoryLine(
                action=review.action,
                total=review.total,
                reason=review.reason,
                by=name,
                at=review.created_at,
                version=v,
                bulk=review.bulk_id is not None,
            )
            for review, name, v in lines
        ],
    )


async def _row(
    db: AsyncSession, evaluation_id: uuid.UUID, entry_id: uuid.UUID, the_rule: HumanCheckRule
) -> Any:
    entry = await db.scalar(
        select(Entry.id).where(Entry.id == entry_id, Entry.evaluation_id == evaluation_id)
    )
    if entry is None:
        raise not_found("That submission")
    marked = await _marked(db, evaluation_id, the_rule)
    row = (await db.execute(select(marked).where(marked.c.entry_id == entry_id))).one_or_none()
    if row is None:
        raise conflict(
            "This submission is not marked on its paper's current version. "
            "Mark it on Evaluate first."
        )
    return row


# ------------------------------------------------------------------ writes


async def _current(
    db: AsyncSession, evaluation_id: uuid.UUID, entry_id: uuid.UUID, ai_result_id: uuid.UUID
) -> tuple[AiResult, RubricVersion]:
    """The marking being decided on, if it is still the one in force."""
    await runs._open_locked(db, evaluation_id)
    row = await _row(db, evaluation_id, entry_id, await rule(db, evaluation_id))
    if row.ai_result_id != ai_result_id:
        raise conflict(
            "This sheet was marked again since you opened it. Look at the new marks first."
        )
    result = await db.get(AiResult, ai_result_id)
    assert result is not None
    version = await db.get(RubricVersion, result.rubric_version_id)
    assert version is not None
    return result, version


def _reason(text: str | None) -> str | None:
    cleaned = (text or "").strip()
    if len(cleaned) > MAX_REASON:
        raise _unprocessable(f"Keep the reason under {MAX_REASON} characters.")
    return cleaned or None


async def accept(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    ai_result_id: uuid.UUID,
    *,
    by: uuid.UUID,
) -> None:
    await _current(db, evaluation_id, entry_id, ai_result_id)
    _add(db, evaluation_id, entry_id, ai_result_id, ReviewAction.ACCEPTED, by=by)
    audit.note(
        db,
        "mark.accepted",
        evaluation_id=evaluation_id,
        target=await audit.student_of(db, entry_id),
    )
    await db.commit()


async def change(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    ai_result_id: uuid.UUID,
    *,
    marks: dict[str, Decimal],
    reason: str | None,
    by: uuid.UUID,
) -> None:
    result, version = await _current(db, evaluation_id, entry_id, ai_result_id)
    by_key = {c["key"]: c for c in version.criteria}
    if sorted(marks) != sorted(by_key):
        raise _unprocessable("Give a mark for every criterion on the paper.")
    given: dict[str, Decimal] = {}
    for key, value in marks.items():
        top = int(by_key[key]["max"])
        if not Decimal(0) <= value <= top:
            raise _unprocessable(f"“{by_key[key]['name']}” is marked out of {top}.")
        given[key] = round3(value)

    same = all(
        given[key] == round3(Decimal(str(result.marks.get(key, {}).get("mark", "0"))))
        for key in given
    )
    why = _reason(reason)
    if same:
        # Nothing changed: that is accepting the AI's marks.
        _add(db, evaluation_id, entry_id, ai_result_id, ReviewAction.ACCEPTED, by=by, reason=why)
    else:
        if why is None:
            raise _unprocessable("Say why your marks differ from the AI's.")
        db.add(
            MarkReview(
                evaluation_id=evaluation_id,
                entry_id=entry_id,
                ai_result_id=ai_result_id,
                action=ReviewAction.CHANGED.value,
                marks={key: str(value) for key, value in given.items()},
                total=total(list(given.values())),
                reason=why,
                by_id=by,
            )
        )
    audit.note(
        db,
        "mark.accepted" if same else "mark.changed",
        evaluation_id=evaluation_id,
        target=await audit.student_of(db, entry_id),
        ai_total=None if same else result.total,
        total=None if same else total(list(given.values())),
        reason=why,
    )
    await db.commit()
    log.info("marks_reviewed", entry_id=str(entry_id), changed=not same)


async def flag(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    ai_result_id: uuid.UUID,
    *,
    note: str | None,
    by: uuid.UUID,
) -> None:
    await _current(db, evaluation_id, entry_id, ai_result_id)
    why = _reason(note)
    if why is None:
        raise _unprocessable("Say what the organiser should look at.")
    _add(db, evaluation_id, entry_id, ai_result_id, ReviewAction.FLAGGED, by=by, reason=why)
    audit.note(
        db,
        "mark.flagged",
        evaluation_id=evaluation_id,
        target=await audit.student_of(db, entry_id),
        reason=why,
    )
    await db.commit()


def _add(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    ai_result_id: uuid.UUID,
    action: ReviewAction,
    *,
    by: uuid.UUID,
    reason: str | None = None,
) -> None:
    db.add(
        MarkReview(
            evaluation_id=evaluation_id,
            entry_id=entry_id,
            ai_result_id=ai_result_id,
            action=action.value,
            reason=reason,
            by_id=by,
        )
    )


async def accept_all(
    db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID | None, *, by: uuid.UUID
) -> int:
    """Accepts the AI's marks on what is left to check that the AI did not flag."""
    return await _bulk(
        db,
        evaluation_id,
        folder_id,
        by=by,
        action=ReviewAction.ACCEPTED,
        where=lambda m: and_(m.c.status == "to_check", ~m.c.ai_flagged),
    )


async def confirm_rest(
    db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID | None, *, by: uuid.UUID
) -> int:
    """Confirms the AI's marks on everything outside the check."""
    return await _bulk(
        db,
        evaluation_id,
        folder_id,
        by=by,
        action=ReviewAction.CONFIRMED,
        where=lambda m: m.c.status == "outside",
    )


async def _bulk(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    folder_id: uuid.UUID | None,
    *,
    by: uuid.UUID,
    action: ReviewAction,
    where: Any,
) -> int:
    await runs._open_locked(db, evaluation_id)
    folder = await runs._folder(db, evaluation_id, folder_id)
    marked = await _marked(db, evaluation_id, await rule(db, evaluation_id))
    bulk_id = uuid.uuid4()
    source = _in_folder(
        select(
            literal(evaluation_id, Uuid),
            marked.c.entry_id,
            marked.c.ai_result_id,
            literal(action.value),
            literal(by, Uuid),
            literal(bulk_id, Uuid),
        ),
        marked,
        folder,
    ).where(where(marked))
    done = await db.execute(
        insert(MarkReview)
        .from_select(
            ["evaluation_id", "entry_id", "ai_result_id", "action", "by_id", "bulk_id"],
            source,
            include_defaults=False,
        )
        .returning(MarkReview.id)
    )
    # Counted from what came back: asyncpg reports no rowcount for INSERT ... SELECT.
    count = len(done.all())
    if count:
        audit.note(
            db,
            "marks.accepted_in_bulk"
            if action is ReviewAction.ACCEPTED
            else "marks.confirmed_in_bulk",
            evaluation_id=evaluation_id,
            target=folder.name if folder else None,
            count=count,
        )
    await db.commit()
    log.info("marks_bulk_reviewed", action=action.value, count=count, bulk_id=str(bulk_id))
    return count


__all__ = [
    "Card",
    "Criterion",
    "Detail",
    "HistoryLine",
    "Show",
    "Sort",
    "Status",
    "Summary",
    "Why",
    "accept",
    "accept_all",
    "change",
    "confirm_rest",
    "detail",
    "flag",
    "latest_decisions",
    "queue",
    "rule",
    "set_rule",
    "summary",
]
