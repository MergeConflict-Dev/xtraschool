"""The merged report: every marked student on one leaderboard (PT-031).

Results go paper by paper; this goes across them. Papers have different
totals -- out of 10 for LKG crayons, out of 40 for Class XI acrylic -- so
students are compared on the **share** of their paper's total, as a
percentage. Final marks, as everywhere: a person's where the human check
changed them, else the AI's.

Filters narrow the population first (state, class, school, status, a flag,
a search); the figures at the top describe that population; then **Top N**
keeps the first N of each class, state or school (or overall) by SQL
``RANK``. A tie at the cut-off keeps everyone in it -- the "tie bucket" -- so
a top 3 can hold four students, and the report says how many groups ran
over rather than silently dropping one.

Worked out on every request. A season is a few tens of thousands of rows;
a materialised view is the next step if that is ever measured slow.
"""

from __future__ import annotations

import io
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal

from openpyxl import Workbook
from sqlalchemy import Numeric, and_, case, cast, func, literal, null, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.models.review import ReviewAction
from extraschool_api.models.rubric import AiResult
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.services import human_check, runs
from extraschool_api.services.results import STATUS_WORDS, _safe
from extraschool_api.services.rubrics import class_key, class_label

Scope = Literal["class", "state", "school", "overall"]
Status = Literal["changed", "accepted", "confirmed", "flagged", "ai_only"]
Sort = Literal[
    "rank",
    "name",
    "school",
    "class",
    "paper",
    "final",
    "ai",
    "change",
    "flags",
    "checked_by",
    "status",
]
Direction = Literal["asc", "desc"]

PAGE_SIZE = 50
_PERSON = (ReviewAction.ACCEPTED.value, ReviewAction.CHANGED.value)


@dataclass(frozen=True)
class Filters:
    state: str | None = None
    class_key: int | None = None
    school: str | None = None
    #: "" means the students with no coordinator.
    coordinator: str | None = None
    status: Status | None = None
    #: An AI flag ("incomplete"), or "any" for a sheet with any flag.
    flag: str | None = None
    q: str | None = None
    top_n: int | None = None
    top_scope: Scope = "class"
    folder_id: uuid.UUID | None = None


@dataclass(frozen=True)
class Kpis:
    students: int
    average_pct: Decimal | None
    spread_pct: Decimal | None
    highest_pct: Decimal | None
    #: Where the top 5% begins: the 95th percentile.
    top5_from_pct: Decimal | None
    #: Accepted or changed by a person in the human check.
    checked_by_person: int


@dataclass(frozen=True)
class Row:
    entry_id: uuid.UUID
    rank: int
    #: The rank within its scope when Top N is on; else the same as rank.
    scope_rank: int
    student: str
    reg_no: str
    class_label: str
    school: str
    state: str
    paper: str
    total: Decimal
    out_of: int
    pct: Decimal
    ai_total: Decimal
    #: Final minus AI: what the human check changed.
    change: Decimal
    flags: list[str]
    checked_by: str | None
    status: Status
    #: The class as a number (-2 LKG ... 12), for grouping by class.
    class_key: int | None = None


@dataclass(frozen=True)
class Options:
    states: list[str]
    classes: list[tuple[int, str]]
    schools: list[str]
    flags: list[str]
    #: "" last when some students have no coordinator.
    coordinators: list[str] = field(default_factory=list)


@dataclass
class Report:
    kpis: Kpis
    options: Options
    rows: list[Row]
    total: int
    #: Groups whose Top N holds more than N because of a tie at the cut-off.
    tied_groups: int
    not_marked: int


def _pct(value: Any) -> Decimal | None:
    return None if value is None else Decimal(value).quantize(Decimal("0.01"))


async def _base(db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID | None) -> Any:
    """Every scored submission with its final marks, before any filter."""
    folder = await runs._folder(db, evaluation_id, folder_id)
    papers = await runs._papers_by_grade(db, evaluation_id)
    states = runs._states(evaluation_id, papers, folder).subquery()
    latest = human_check.latest_decisions(evaluation_id)

    def by_grade(values: dict[str, Any]) -> Any:
        if not values:
            return null()
        return case(*[(states.c.grade == g, v) for g, v in values.items()], else_=None)

    out_of = by_grade({g: p.out_of for g, p in papers.items()})
    paper = by_grade({g: p.name for g, p in papers.items()})
    klass = by_grade({g: class_key(g) for g in papers})
    changed = latest.c.action == ReviewAction.CHANGED.value
    final = case((changed, latest.c.human_total), else_=AiResult.total)
    return (
        select(
            states.c.entry_id,
            Student.name,
            Student.reg_no,
            Student.class_label,
            Student.school,
            Student.state.label("region"),
            Student.coordinator,
            klass.label("class_key"),
            paper.label("paper"),
            out_of.label("out_of"),
            final.label("final"),
            AiResult.total.label("ai_total"),
            AiResult.flags.label("ai_flags"),
            (final * 100 / func.nullif(out_of, 0)).label("pct"),
            func.coalesce(latest.c.action, "ai_only").label("status"),
            case((latest.c.action.in_(_PERSON), User.name), else_=None).label("checked_by"),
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
        .outerjoin(latest, latest.c.ai_result_id == AiResult.id)
        .outerjoin(User, User.id == latest.c.decided_by)
        .where(states.c.state == "scored")
        .subquery()
    )


def _filtered(base: Any, filters: Filters) -> Any:
    statement = select(base)
    if filters.state:
        statement = statement.where(base.c.region == filters.state)
    if filters.class_key is not None:
        statement = statement.where(base.c.class_key == filters.class_key)
    if filters.school:
        statement = statement.where(base.c.school == filters.school)
    if filters.coordinator is not None:
        statement = statement.where(runs.by_coordinator(base.c.coordinator, filters.coordinator))
    if filters.status:
        statement = statement.where(base.c.status == filters.status)
    if filters.flag == "any":
        statement = statement.where(func.jsonb_array_length(base.c.ai_flags) > 0)
    elif filters.flag:
        statement = statement.where(base.c.ai_flags.op("@>")(cast([filters.flag], JSONB)))
    if filters.q and filters.q.strip():
        needle = f"%{filters.q.strip()}%"
        statement = statement.where(
            or_(
                base.c.name.ilike(needle),
                base.c.reg_no.ilike(needle),
                base.c.school.ilike(needle),
            )
        )
    return statement.subquery()


def _ranked(filtered: Any, filters: Filters) -> Any:
    partition: Any = {
        "class": filtered.c.class_key,
        "state": filtered.c.region,
        "school": filtered.c.school,
        "overall": literal(1),
    }[filters.top_scope]
    return select(
        filtered,
        func.rank().over(order_by=filtered.c.pct.desc()).label("rank"),
        func.rank()
        .over(partition_by=partition, order_by=filtered.c.pct.desc())
        .label("scope_rank"),
        partition.label("scope_key"),
    ).subquery()


def _row(row: Any) -> Row:
    return Row(
        entry_id=row.entry_id,
        rank=int(row.rank),
        scope_rank=int(row.scope_rank),
        student=row.name,
        reg_no=row.reg_no,
        class_label=row.class_label,
        school=row.school,
        state=row.region,
        paper=row.paper or "",
        total=row.final,
        out_of=int(row.out_of or 0),
        pct=_pct(row.pct) or Decimal("0"),
        ai_total=row.ai_total,
        change=row.final - row.ai_total,
        flags=list(row.ai_flags or []),
        checked_by=row.checked_by,
        status=row.status,
        class_key=None if row.class_key is None else int(row.class_key),
    )


def _order(shown: Any, sort: Sort, direction: Direction, *, grouped: bool) -> list[Any]:
    """The clicked column first, either way; rank and name break ties.

    With a top-N cut the rank order keeps each group's top N together, which
    is the point of asking for them.
    """
    if sort == "rank":
        rank = shown.c.rank.desc() if direction == "desc" else shown.c.rank.asc()
        return [shown.c.scope_key if grouped else literal(1), rank, shown.c.name]
    column: Any = {
        "name": shown.c.name,
        "school": shown.c.school,
        "class": shown.c.class_key,
        "paper": shown.c.paper,
        "final": shown.c.pct,
        "ai": shown.c.ai_total,
        "change": shown.c.final - shown.c.ai_total,
        "flags": func.coalesce(func.jsonb_array_length(shown.c.ai_flags), 0),
        "checked_by": shown.c.checked_by,
        "status": shown.c.status,
    }[sort]
    lead = (column.desc() if direction == "desc" else column.asc()).nulls_last()
    return [lead, shown.c.rank, shown.c.name]


async def report(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    filters: Filters,
    *,
    sort: Sort = "rank",
    direction: Direction = "asc",
    page: int = 1,
    page_size: int = PAGE_SIZE,
) -> Report:
    await runs._contest(db, evaluation_id)
    base = await _base(db, evaluation_id, filters.folder_id)
    filtered = _filtered(base, filters)
    ranked = _ranked(filtered, filters)

    shown = select(ranked)
    if filters.top_n:
        shown = shown.where(ranked.c.scope_rank <= filters.top_n)
    shown_q = shown.subquery()

    k = (
        await db.execute(
            select(
                func.count(),
                func.avg(filtered.c.pct),
                func.stddev_pop(filtered.c.pct),
                func.max(filtered.c.pct),
                func.percentile_cont(0.95).within_group(filtered.c.pct.cast(Numeric)),
                func.count().filter(filtered.c.status.in_(_PERSON)),
            )
        )
    ).one()
    kpis = Kpis(
        students=int(k[0]),
        average_pct=_pct(k[1]),
        spread_pct=_pct(k[2]),
        highest_pct=_pct(k[3]),
        top5_from_pct=_pct(k[4]),
        checked_by_person=int(k[5]),
    )

    tied = 0
    if filters.top_n:
        over = (
            select(shown_q.c.scope_key)
            .group_by(shown_q.c.scope_key)
            .having(func.count() > filters.top_n)
            .subquery()
        )
        tied = int(await db.scalar(select(func.count()).select_from(over)) or 0)

    order = _order(shown_q, sort, direction, grouped=bool(filters.top_n))
    count = int(await db.scalar(select(func.count()).select_from(shown_q)) or 0)
    rows = (
        await db.execute(
            select(shown_q)
            .order_by(*order, shown_q.c.entry_id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()

    states = (await db.scalars(select(base.c.region).distinct().order_by(base.c.region))).all()
    keys = (
        await db.scalars(
            select(base.c.class_key)
            .where(base.c.class_key.is_not(None))
            .distinct()
            .order_by(base.c.class_key)
        )
    ).all()
    schools = (await db.scalars(select(base.c.school).distinct().order_by(base.c.school))).all()
    flags = (
        await db.scalars(select(func.jsonb_array_elements_text(base.c.ai_flags)).distinct())
    ).all()
    coordinators = (await db.scalars(select(base.c.coordinator).distinct())).all()

    papers = await runs._papers_by_grade(db, evaluation_id)
    folder = await runs._folder(db, evaluation_id, filters.folder_id)
    states_q = runs._states(evaluation_id, papers, folder).subquery()
    not_marked = int(
        await db.scalar(select(func.count()).where(states_q.c.state.in_(("pending", "stale")))) or 0
    )
    return Report(
        kpis=kpis,
        options=Options(
            states=[s for s in states if s],
            classes=[(int(key), class_label(int(key))) for key in keys],
            schools=[s for s in schools if s],
            flags=sorted(flags),
            coordinators=sorted(c for c in coordinators if c)
            + ([""] if any(not c for c in coordinators) else []),
        ),
        rows=[_row(row) for row in rows],
        total=count,
        tied_groups=tied,
        not_marked=not_marked,
    )


async def report_xlsx(
    db: AsyncSession, evaluation_id: uuid.UUID, filters: Filters, *, describe: str
) -> tuple[str, bytes]:
    """The report as filtered, every row, with the filters written on top."""
    contest = await runs._contest(db, evaluation_id)
    found = await report(db, evaluation_id, filters, page_size=1_000_000)
    book = Workbook(write_only=True)
    sheet = book.create_sheet("Merged report")
    sheet.append([_safe(f"{contest.name} -- merged report")])
    sheet.append([_safe(describe or "Everyone marked")])
    sheet.append([])
    sheet.append(
        [
            "Rank",
            "REG NO",
            "Name",
            "Class",
            "School",
            "State",
            "Paper",
            "Final",
            "Out of",
            "%",
            "AI",
            "Change",
            "Flags",
            "Checked by",
            "Status",
        ]
    )
    for row in found.rows:
        sheet.append(
            [
                row.scope_rank if filters.top_n else row.rank,
                _safe(row.reg_no),
                _safe(row.student),
                _safe(row.class_label),
                _safe(row.school),
                _safe(row.state),
                _safe(row.paper),
                float(row.total),
                row.out_of,
                float(row.pct),
                float(row.ai_total),
                float(row.change),
                ", ".join(row.flags),
                _safe(row.checked_by or ""),
                STATUS_WORDS[row.status],
            ]
        )
    buffer = io.BytesIO()
    book.save(buffer)
    return f"{contest.name} merged report.xlsx", buffer.getvalue()


__all__ = ["PAGE_SIZE", "Filters", "Kpis", "Options", "Report", "Row", "report", "report_xlsx"]
