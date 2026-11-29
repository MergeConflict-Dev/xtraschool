"""The contest's Overview in numbers (PT-037).

Everything here is read from what the other steps already keep -- the
master, the entries, the marks, the decisions, the audit log -- so the
Overview can never disagree with the step it summarises. Four things:

* **Figures**: students, sheets received, marked by the AI, checked by a
  person.
* **Progress by class**: the same four per class, in class order, because a
  class is how a contest is run and how its prizes are given.
* **Needs attention**: each thing a person has to act on, with how many --
  missing sheets, duplicates, unreadable or unknown labels, classes with no
  paper, marks made on an older paper, sheets waiting for the human check,
  sheets a checker flagged for the organiser.
* **Recent activity**: the last lines of the audit log, for those allowed
  to read it.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.models.audit import AuditLine
from extraschool_api.models.intake import Entry
from extraschool_api.models.review import HumanCheckRule, ReviewAction
from extraschool_api.models.rubric import AiResult
from extraschool_api.models.student import Student
from extraschool_api.services import human_check, reconcile, runs

#: Decisions that mean a person has looked at the marks and settled them.
SETTLED = (ReviewAction.ACCEPTED.value, ReviewAction.CHANGED.value, ReviewAction.CONFIRMED.value)

RECENT = 8


@dataclass
class ClassProgress:
    label: str
    order: int
    students: int = 0
    received: int = 0
    marked: int = 0
    checked: int = 0


@dataclass(frozen=True)
class Attention:
    missing: int
    duplicates: int
    unknown: int
    no_code: int
    no_paper: int
    #: Marked, but on a paper version that has since changed.
    stale: int
    to_check: int
    #: Flagged by a checker for the organiser.
    flagged: int


@dataclass
class Dashboard:
    students: int
    received: int
    marked: int
    checked: int
    by_class: list[ClassProgress]
    attention: Attention
    rule: HumanCheckRule
    in_check: int
    recent: list[AuditLine] = field(default_factory=list)


async def dashboard(db: AsyncSession, evaluation_id: uuid.UUID, *, with_recent: bool) -> Dashboard:
    tally = await reconcile.summary(db, evaluation_id)
    the_rule, check = await human_check.summary(db, evaluation_id)

    papers = await runs._papers_by_grade(db, evaluation_id)
    states = runs._states(evaluation_id, papers, None).subquery()

    classes: dict[str, ClassProgress] = {}

    def row(grade: str) -> ClassProgress:
        label = runs._label(grade)
        if label not in classes:
            classes[label] = ClassProgress(label=label, order=runs._label_order(label))
        return classes[label]

    for grade, n in await db.execute(
        select(Student.grade, func.count())
        .where(Student.evaluation_id == evaluation_id)
        .group_by(Student.grade)
    ):
        row(grade).students += int(n)

    for grade, n in await db.execute(
        select(Student.grade, func.count(func.distinct(Entry.student_id)))
        .join(Entry, Entry.student_id == Student.id)
        .where(Entry.evaluation_id == evaluation_id)
        .group_by(Student.grade)
    ):
        row(grade).received += int(n)

    by_state: dict[str, int] = {}
    for grade, state, n in await db.execute(
        select(
            states.c.grade, states.c.state, func.count(func.distinct(states.c.student_id))
        ).group_by(states.c.grade, states.c.state)
    ):
        by_state[state] = by_state.get(state, 0) + int(n)
        if state == "scored":
            row(grade).marked += int(n)

    latest = human_check.latest_decisions(evaluation_id)
    for grade, n in await db.execute(
        select(Student.grade, func.count(func.distinct(Entry.student_id)))
        .select_from(latest)
        .join(AiResult, AiResult.id == latest.c.ai_result_id)
        .join(Entry, Entry.id == AiResult.entry_id)
        .join(Student, Student.id == Entry.student_id)
        .where(latest.c.action.in_(SETTLED))
        .group_by(Student.grade)
    ):
        row(grade).checked += int(n)

    no_paper = int(
        (
            await db.execute(
                select(func.count()).select_from(states).where(states.c.state == "no_paper")
            )
        ).scalar_one()
    )

    recent: list[AuditLine] = []
    if with_recent:
        recent = list(
            (
                await db.execute(
                    select(AuditLine)
                    .where(AuditLine.evaluation_id == evaluation_id)
                    .order_by(AuditLine.at.desc(), AuditLine.id.desc())
                    .limit(RECENT)
                )
            ).scalars()
        )

    ordered = sorted(classes.values(), key=lambda c: (c.order, c.label))
    return Dashboard(
        students=tally.students,
        received=tally.received,
        marked=sum(c.marked for c in ordered),
        checked=sum(c.checked for c in ordered),
        by_class=ordered,
        attention=Attention(
            missing=tally.missing,
            duplicates=tally.duplicates,
            unknown=tally.unknown,
            no_code=tally.no_code,
            no_paper=no_paper,
            stale=by_state.get("stale", 0),
            to_check=check.to_check,
            flagged=check.flagged,
        ),
        rule=the_rule,
        in_check=check.in_check,
        recent=recent,
    )


__all__ = ["Attention", "ClassProgress", "Dashboard", "dashboard"]
