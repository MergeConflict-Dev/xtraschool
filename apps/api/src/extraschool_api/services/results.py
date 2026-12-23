"""Results: the ranked marks, paper by paper (PT-026).

A submission's **final** marks are the AI's, unless a person changed them in
the human check, in which case they are the person's. Only submissions
marked on their paper's current version are in the results; the rest are
counted as "not marked yet" so nobody mistakes a short list for a complete
one.

Results are shown **one paper at a time**, because a paper is what decides
the columns: crayons for LKG are marked on different criteria, out of a
different total, from acrylic for Class XI. Within a paper the rank is
within each class by default (prizes are given by class), or within each
state, or across the paper -- SQL ``RANK``, so equal marks share a rank and
the next rank skips. The rank is over the rows in view: results for one
folder rank that folder's students among themselves.

A submission flagged for the organiser and not yet resolved is listed with
its status, so it is visible rather than silently in or out.

The Excel file has a sheet per paper with the same columns, built in the
request: openpyxl's write-only mode writes 20,000 rows in a few seconds.
"""

from __future__ import annotations

import io
import re
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal

from openpyxl import Workbook
from sqlalchemy import Numeric, and_, case, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.models.review import ReviewAction
from extraschool_api.models.rubric import AiResult, Rubric, RubricVersion
from extraschool_api.models.student import Student
from extraschool_api.services import human_check, runs
from extraschool_api.services.rubrics import class_key, class_label

RankBy = Literal["class", "state", "overall"]
Direction = Literal["asc", "desc"]
#: The columns a results table sorts by. A criterion is `mark:<its key>`.
SORTS = ("rank", "student", "class", "total", "ai", "status")
Status = Literal["changed", "accepted", "confirmed", "flagged", "ai_only"]

PAGE_SIZE = 50


@dataclass(frozen=True)
class Column:
    key: str
    name: str
    max: int


@dataclass(frozen=True)
class PaperTab:
    id: uuid.UUID
    name: str
    classes: list[str]
    #: Marked on its current version: what its results list.
    marked: int


@dataclass(frozen=True)
class Row:
    entry_id: uuid.UUID
    rank: int
    #: What the rank is within: "Class I", "TAMIL NADU" or "the paper".
    rank_in: str
    student: str
    reg_no: str
    class_label: str
    school: str
    state: str
    marks: dict[str, Decimal]
    total: Decimal
    ai_total: Decimal
    status: Status


@dataclass(frozen=True)
class ClassOption:
    #: The class number `class_key` gives: 10 is Class X.
    key: int
    name: str


@dataclass
class Results:
    papers: list[PaperTab]
    paper: PaperTab | None
    version: int | None
    columns: list[Column]
    out_of: int
    rank_by: RankBy
    rows: list[Row]
    total: int
    #: On this paper, not marked on its current version yet.
    not_marked: int
    #: Flagged for the organiser and not resolved: not final.
    flagged: int
    #: Changed by a person in the human check.
    changed: int = 0
    #: The classes this paper is set for, to filter by.
    classes: list[ClassOption] = field(default_factory=list)


async def _tabs(db: AsyncSession, evaluation_id: uuid.UUID) -> list[PaperTab]:
    rubrics = (
        await db.scalars(
            select(Rubric)
            .where(Rubric.evaluation_id == evaluation_id)
            .order_by(Rubric.position, Rubric.name)
        )
    ).all()
    # Youngest classes first: LKG & UKG, Classes I-III, ... -- the order a
    # results sheet is read in, which the papers' names do not sort into.
    rubrics = sorted(rubrics, key=lambda r: (min(r.classes), r.position, r.name.lower()))
    papers = await runs._papers_by_grade(db, evaluation_id)
    states = runs._states(evaluation_id, papers, None).subquery()
    counts: dict[uuid.UUID, int] = {}
    for grade, n in (
        await db.execute(
            select(states.c.grade, func.count())
            .where(states.c.state == "scored")
            .group_by(states.c.grade)
        )
    ).all():
        paper = papers.get(grade)
        if paper is not None:
            counts[paper.rubric_id] = counts.get(paper.rubric_id, 0) + int(n)
    return [
        PaperTab(
            id=r.id,
            name=r.name,
            classes=[class_label(k) for k in sorted(r.classes)],
            marked=counts.get(r.id, 0),
        )
        for r in rubrics
    ]


def _ranked(
    evaluation_id: uuid.UUID,
    papers: dict[str, runs.Paper],
    folder: Any,
    rubric_id: uuid.UUID,
    rank_by: RankBy,
) -> Any:
    """The scored submissions on one paper, with final marks and rank."""
    grades = [g for g, p in papers.items() if p.rubric_id == rubric_id]
    states = runs._states(evaluation_id, papers, folder).subquery()
    latest = human_check.latest_decisions(evaluation_id)
    klass: Any = (
        case(*[(states.c.grade == g, class_key(g)) for g in grades], else_=None)
        if grades
        else literal(0)
    )
    changed = latest.c.action == ReviewAction.CHANGED.value
    final = case((changed, latest.c.human_total), else_=AiResult.total)
    partition: Any = {"class": klass, "state": Student.state, "overall": literal(1)}[rank_by]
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
            AiResult.marks.label("ai_marks"),
            AiResult.total.label("ai_total"),
            latest.c.action,
            latest.c.human_marks,
            final.label("final"),
            func.rank().over(partition_by=partition, order_by=final.desc()).label("rank"),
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
        .where(states.c.state == "scored", states.c.grade.in_(grades))
        .subquery()
    )


def _row(row: Any, columns: list[Column], rank_by: RankBy) -> Row:
    human = row.human_marks if row.action == ReviewAction.CHANGED.value else None
    marks = {
        c.key: Decimal(
            str(human[c.key] if human else (row.ai_marks.get(c.key) or {}).get("mark", "0"))
        )
        for c in columns
    }
    status: Status = row.action or "ai_only"
    rank_in = {
        "class": class_label(row.class_key) if row.class_key is not None else "",
        "state": row.region,
        "overall": "the paper",
    }[rank_by]
    return Row(
        entry_id=row.entry_id,
        rank=int(row.rank),
        rank_in=rank_in,
        student=row.name,
        reg_no=row.reg_no,
        class_label=row.class_label,
        school=row.school,
        state=row.region,
        marks=marks,
        total=row.final,
        ai_total=row.ai_total,
        status=status,
    )


def _keys(grades: list[str]) -> list[int]:
    """The class numbers these grades read as, in school order."""
    return sorted({k for k in map(class_key, grades) if k is not None})


def _order(
    ranked: Any,
    rank_by: RankBy,
    columns: list[Column],
    sort: str = "rank",
    direction: Direction = "asc",
) -> list[Any]:
    """Rank order by default; any column, either way, when a header is clicked.

    Rank order keeps the rank groups together (Class I's ranks, then Class
    II's) because a rank only means something inside its group. Any other
    column sorts the whole paper by it, with rank and name to break ties.
    """
    tail = [ranked.c.name, ranked.c.reg_no, ranked.c.entry_id]
    if sort == "rank":
        group: list[Any] = {
            "class": [ranked.c.class_key],
            "state": [ranked.c.region],
            "overall": [],
        }[rank_by]
        rank = ranked.c.rank.desc() if direction == "desc" else ranked.c.rank.asc()
        return [*group, rank, *tail]

    changed = ranked.c.action == ReviewAction.CHANGED.value
    keys = {c.key for c in columns}
    if sort.startswith("mark:") and sort[5:] in keys:
        key = sort[5:]
        column: Any = case(
            (changed, ranked.c.human_marks[key].astext.cast(Numeric)),
            else_=ranked.c.ai_marks[(key, "mark")].astext.cast(Numeric),
        )
    elif sort in SORTS:
        column = {
            "student": ranked.c.name,
            "class": ranked.c.class_key,
            "total": ranked.c.final,
            "ai": ranked.c.ai_total,
            "status": func.coalesce(ranked.c.action, "ai_only"),
        }[sort]
    else:
        raise ProblemError(
            422, ErrorCode.UNPROCESSABLE, f"Results cannot be sorted by {sort[:40]!r}."
        )
    lead = (column.desc() if direction == "desc" else column.asc()).nulls_last()
    return [lead, ranked.c.rank, *tail]


async def results(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    *,
    paper_id: uuid.UUID | None = None,
    rank_by: RankBy = "class",
    folder_id: uuid.UUID | None = None,
    q: str | None = None,
    klass: int | None = None,
    coordinator: str | None = None,
    entry_id: uuid.UUID | None = None,
    sort: str = "rank",
    direction: Direction = "asc",
    page: int = 1,
    page_size: int = PAGE_SIZE,
) -> Results:
    await runs._contest(db, evaluation_id)
    folder = await runs._folder(db, evaluation_id, folder_id)
    tabs = await _tabs(db, evaluation_id)
    if paper_id is not None:
        tab = next((t for t in tabs if t.id == paper_id), None)
        if tab is None:
            raise not_found("That paper")
    else:
        # The first paper with marks, so the page opens on something.
        tab = next((t for t in tabs if t.marked), tabs[0] if tabs else None)
    if tab is None:
        return Results(
            papers=tabs,
            paper=None,
            version=None,
            columns=[],
            out_of=0,
            rank_by=rank_by,
            rows=[],
            total=0,
            not_marked=0,
            flagged=0,
        )

    version = await db.scalar(
        select(RubricVersion)
        .where(RubricVersion.rubric_id == tab.id)
        .order_by(RubricVersion.version.desc())
        .limit(1)
    )
    assert version is not None
    columns = [Column(c["key"], c["name"], int(c["max"])) for c in version.criteria]

    papers = await runs._papers_by_grade(db, evaluation_id)
    ranked = _ranked(evaluation_id, papers, folder, tab.id, rank_by)
    statement = select(ranked)
    if q and q.strip():
        needle = f"%{q.strip()}%"
        statement = statement.where(
            or_(
                ranked.c.name.ilike(needle),
                ranked.c.reg_no.ilike(needle),
                ranked.c.school.ilike(needle),
            )
        )
    if klass is not None:
        # A view of the ranked rows, not a re-rank: ranking within each state
        # and showing Class X still shows each child's rank in their state.
        statement = statement.where(ranked.c.class_key == klass)
    if coordinator is not None:
        # Empty means the students the master gave no coordinator.
        statement = statement.where(
            ranked.c.coordinator.is_(None)
            if coordinator == ""
            else ranked.c.coordinator == coordinator
        )
    if entry_id is not None:
        statement = statement.where(ranked.c.entry_id == entry_id)
    count = int(await db.scalar(select(func.count()).select_from(statement.subquery())) or 0)
    rows = (
        await db.execute(
            statement.order_by(*_order(ranked, rank_by, columns, sort, direction))
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()

    flagged, changed = (
        await db.execute(
            select(
                func.count().filter(ranked.c.action == ReviewAction.FLAGGED.value),
                func.count().filter(ranked.c.action == ReviewAction.CHANGED.value),
            )
        )
    ).one()
    grades = [g for g, p in papers.items() if p.rubric_id == tab.id]
    states = runs._states(evaluation_id, papers, folder).subquery()
    not_marked = int(
        await db.scalar(
            select(func.count()).where(
                states.c.grade.in_(grades), states.c.state.in_(("pending", "stale"))
            )
        )
        or 0
    )
    return Results(
        papers=tabs,
        paper=tab,
        version=version.version,
        columns=columns,
        out_of=sum(c.max for c in columns),
        rank_by=rank_by,
        rows=[_row(row, columns, rank_by) for row in rows],
        total=count,
        not_marked=not_marked,
        flagged=int(flagged),
        changed=int(changed),
        classes=[ClassOption(key=k, name=class_label(k)) for k in _keys(grades)],
    )


# ------------------------------------------------------------------ excel

STATUS_WORDS: dict[str, str] = {
    "changed": "Changed by a person",
    "accepted": "Checked by a person",
    "confirmed": "AI marks confirmed",
    "flagged": "Flagged for the organiser",
    "ai_only": "AI marks, not confirmed",
}
RANK_WORDS = {"class": "Rank in class", "state": "Rank in state", "overall": "Rank"}


def _safe(value: object) -> object:
    """A cell a spreadsheet will not run as a formula."""
    if isinstance(value, str) and value[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + value
    return value


def _sheet_title(name: str, taken: set[str]) -> str:
    base = re.sub(r"[\[\]:*?/\\]", " ", name).strip()[:31] or "Paper"
    title, n = base, 2
    while title.lower() in taken:
        suffix = f" ({n})"
        title, n = base[: 31 - len(suffix)] + suffix, n + 1
    taken.add(title.lower())
    return title


async def results_xlsx(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    *,
    rank_by: RankBy = "class",
    folder_id: uuid.UUID | None = None,
) -> tuple[str, bytes]:
    contest = await runs._contest(db, evaluation_id)
    tabs = await _tabs(db, evaluation_id)
    book = Workbook(write_only=True)
    taken: set[str] = set()
    for tab in tabs:
        found = await results(
            db,
            evaluation_id,
            paper_id=tab.id,
            rank_by=rank_by,
            folder_id=folder_id,
            page_size=1_000_000,
        )
        sheet = book.create_sheet(_sheet_title(tab.name, taken))
        sheet.append(
            [
                RANK_WORDS[rank_by],
                "REG NO",
                "Name",
                "Class",
                "School",
                "State",
                *[f"{c.name} (/{c.max})" for c in found.columns],
                "Total",
                "Out of",
                "AI total",
                "Status",
            ]
        )
        for row in found.rows:
            sheet.append(
                [
                    row.rank,
                    _safe(row.reg_no),
                    _safe(row.student),
                    _safe(row.class_label),
                    _safe(row.school),
                    _safe(row.state),
                    *[float(row.marks[c.key]) for c in found.columns],
                    float(row.total),
                    found.out_of,
                    float(row.ai_total),
                    STATUS_WORDS[row.status],
                ]
            )
    if not tabs:
        book.create_sheet("Results").append(["No papers are set for this contest yet."])
    buffer = io.BytesIO()
    book.save(buffer)
    return f"{contest.name} results.xlsx", buffer.getvalue()


__all__ = [
    "PAGE_SIZE",
    "Column",
    "PaperTab",
    "RankBy",
    "Results",
    "Row",
    "Status",
    "results",
    "results_xlsx",
]
