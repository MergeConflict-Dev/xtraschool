"""Who has sent sheets and who has not (PT-015, PT-007).

Schools send their bundles one at a time, often weeks apart, so the
question after every upload is "what is still missing, and whose is it?".
Everything here is counted from two tables: the master (`students`) and
what the scans made (`entries`). A student with an entry has been received;
one with none is missing; one with two or more is a duplicate waiting for
Keep this one on the entries screen.

Also here, because it is the same reconciliation run the other way:
`rematch_loose`, which the master import calls so that sheets uploaded
before their students were in the master stop being unknown the moment
they are.
"""

from __future__ import annotations

import csv
import io
import uuid
from dataclasses import dataclass
from typing import Any, Literal

import structlog
from sqlalchemy import Select, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import not_found
from extraschool_api.models.evaluation import Evaluation, Module
from extraschool_api.models.intake import Entry, MatchBy, Reading, Sheet, UploadBatch
from extraschool_api.models.student import Student
from extraschool_api.services import classes
from extraschool_api.services.rubrics import class_label

log = structlog.get_logger()

Status = Literal["received", "missing", "duplicate"]
StudentSort = Literal["name", "reg_no", "school", "class", "coordinator", "sheet"]
Direction = Literal["asc", "desc"]

DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 200
#: The largest master a contest holds (student_sheets.MAX_ROWS).
MAX_CSV_ROWS = 60_000


# ------------------------------------------------------------------ summary


@dataclass(frozen=True)
class Tally:
    students: int
    received: int

    @property
    def missing(self) -> int:
        return self.students - self.received


@dataclass(frozen=True)
class SchoolRow(Tally):
    state: str
    school: str


@dataclass(frozen=True)
class CoordinatorRow(Tally):
    coordinator: str | None
    coordinator_mobile: str | None
    schools: int


@dataclass(frozen=True)
class Summary:
    students: int
    received: int
    #: Students with more than one submission.
    duplicates: int
    #: Loose pages: a label naming nobody in the master, and no label at all.
    unknown: int
    no_code: int
    by_school: list[SchoolRow]
    by_coordinator: list[CoordinatorRow]
    by_class: list[classes.ClassCount]

    @property
    def missing(self) -> int:
        return self.students - self.received


def _entry_counts(evaluation_id: uuid.UUID) -> Any:
    """Submissions per student, as a subquery to outer-join the master to."""
    return (
        select(Entry.student_id.label("student_id"), func.count().label("entries"))
        .where(Entry.evaluation_id == evaluation_id)
        .group_by(Entry.student_id)
        .subquery("entry_counts")
    )


async def summary(db: AsyncSession, evaluation_id: uuid.UUID) -> Summary:
    await _contest(db, evaluation_id)
    counts = _entry_counts(evaluation_id)
    received = func.count(counts.c.student_id)
    duplicate = func.count(case((counts.c.entries > 1, 1)))

    def tallied(*columns: Any) -> Select[Any]:
        return (
            select(*columns, func.count().label("students"), received.label("received"))
            .select_from(Student)
            .outerjoin(counts, counts.c.student_id == Student.id)
            .where(Student.evaluation_id == evaluation_id)
        )

    total = (
        await db.execute(
            select(func.count(), received, duplicate)
            .select_from(Student)
            .outerjoin(counts, counts.c.student_id == Student.id)
            .where(Student.evaluation_id == evaluation_id)
        )
    ).one()

    schools = await db.execute(
        tallied(Student.state, Student.school)
        .group_by(Student.state, Student.school)
        .order_by(Student.state, Student.school)
    )
    coordinators = await db.execute(
        tallied(
            Student.coordinator,
            Student.coordinator_mobile,
            func.count(func.distinct(Student.school)).label("schools"),
        )
        .group_by(Student.coordinator, Student.coordinator_mobile)
        .order_by(Student.coordinator.asc().nulls_last(), Student.coordinator_mobile)
    )

    grades = await db.execute(tallied(Student.grade).group_by(Student.grade))

    loose = dict(
        (
            await db.execute(
                select(Sheet.reading, func.count())
                .where(Sheet.evaluation_id == evaluation_id, Sheet.entry_id.is_(None))
                .group_by(Sheet.reading)
            )
        ).all()
    )

    return Summary(
        students=int(total[0]),
        received=int(total[1]),
        duplicates=int(total[2]),
        unknown=int(loose.get(Reading.UNKNOWN_STUDENT.value, 0)),
        no_code=int(loose.get(Reading.NO_CODE.value, 0)) + int(loose.get(Reading.FOREIGN.value, 0)),
        by_school=[
            SchoolRow(state=r.state, school=r.school, students=r.students, received=r.received)
            for r in schools.all()
        ],
        by_coordinator=[
            CoordinatorRow(
                coordinator=r.coordinator,
                coordinator_mobile=r.coordinator_mobile,
                schools=r.schools,
                students=r.students,
                received=r.received,
            )
            for r in coordinators.all()
        ],
        by_class=classes.counted((r.grade, r.students, r.received) for r in grades.all()),
    )


# ----------------------------------------------------------------- students


@dataclass(frozen=True)
class StudentFilters:
    q: str | None = None
    state: str | None = None
    school: str | None = None
    #: An empty string means "students with no coordinator".
    coordinator: str | None = None
    status: Status | None = None
    #: A class number: 10 is Class X, -2 is LKG.
    klass: int | None = None


def _students(evaluation_id: uuid.UUID, filters: StudentFilters) -> Any:
    counts = _entry_counts(evaluation_id)
    entries = func.coalesce(counts.c.entries, 0).label("entries")
    stmt = (
        select(Student, entries)
        .outerjoin(counts, counts.c.student_id == Student.id)
        .where(Student.evaluation_id == evaluation_id)
    )
    if filters.q:
        pattern = _like(filters.q.strip())
        stmt = stmt.where(
            or_(
                Student.name.ilike(pattern, escape="\\"),
                Student.reg_no.ilike(pattern, escape="\\"),
                Student.school.ilike(pattern, escape="\\"),
            )
        )
    if filters.state:
        stmt = stmt.where(Student.state == filters.state)
    if filters.school:
        stmt = stmt.where(Student.school == filters.school)
    if filters.coordinator is not None:
        stmt = stmt.where(
            Student.coordinator.is_(None)
            if filters.coordinator == ""
            else Student.coordinator == filters.coordinator
        )
    if filters.klass is not None:
        stmt = stmt.where(Student.grade.in_(classes.spellings(filters.klass)))
    if filters.status == "missing":
        stmt = stmt.where(counts.c.student_id.is_(None))
    elif filters.status == "received":
        stmt = stmt.where(counts.c.student_id.is_not(None))
    elif filters.status == "duplicate":
        stmt = stmt.where(counts.c.entries > 1)
    return stmt


def _order(sort: StudentSort, direction: Direction, entries: Any) -> list[Any]:
    """The sort column first, in the asked direction; the rest keep it stable.

    Only the first column turns round on "desc": a list sorted by school,
    newest first, still reads class by class, name by name inside a school.
    """
    first: dict[StudentSort, Any] = {
        "name": Student.name,
        "reg_no": Student.reg_no,
        "school": Student.school,
        "class": classes.order(Student.grade),
        "coordinator": Student.coordinator,
        "sheet": entries,
    }
    then: dict[StudentSort, list[Any]] = {
        "name": [Student.reg_no],
        "reg_no": [],
        "school": [Student.state, classes.order(Student.grade), Student.section, Student.name],
        "class": [Student.section, Student.name],
        "coordinator": [Student.school, Student.name],
        "sheet": [Student.name],
    }
    column = first[sort]
    lead = column.desc() if direction == "desc" else column.asc()
    # Blanks (no coordinator) go last either way: they are the odd ones out.
    lead = lead.nulls_last()
    return [lead, *then[sort], Student.id]


#: The CSV's fixed order: the way the sheets will be handled.
_CSV_ORDER = (Student.state, Student.school, Student.grade, Student.section, Student.name)


async def list_students(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    filters: StudentFilters,
    *,
    sort: StudentSort = "name",
    direction: Direction = "asc",
    page: int = 1,
    page_size: int = DEFAULT_PAGE_SIZE,
) -> tuple[list[tuple[Student, int]], int]:
    """One page of the master with each student's submission count."""
    await _contest(db, evaluation_id)
    stmt = _students(evaluation_id, filters)
    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    entries = stmt.selected_columns.entries
    rows = await db.execute(
        stmt.order_by(*_order(sort, direction, entries))
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return [(student, int(entries)) for student, entries in rows.all()], total


def _cell(value: object) -> str:
    """A CSV cell that a spreadsheet will not run as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


async def students_csv(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    filters: StudentFilters,
    *,
    with_mobile: bool,
) -> tuple[str, bytes]:
    """The filtered list as a CSV a coordinator can be sent, and its name."""
    evaluation = await _contest(db, evaluation_id)
    rows = await db.execute(
        _students(evaluation_id, filters).order_by(*_CSV_ORDER).limit(MAX_CSV_ROWS)
    )
    buffer = io.StringIO()
    out = csv.writer(buffer)
    header = ["REG NO", "NAME", "CLASS", "SCHOOL", "STATE", "COORDINATOR"]
    if with_mobile:
        header.append("COORDINATOR MOBILE")
    out.writerow([*header, "SHEETS RECEIVED"])
    for student, entries in rows.all():
        line = [
            student.reg_no,
            student.name,
            student.class_label,
            student.school,
            student.state,
            student.coordinator,
        ]
        if with_mobile:
            line.append(student.coordinator_mobile)
        out.writerow([_cell(value) for value in line] + ["yes" if entries else "no"])

    parts = [evaluation.name, filters.status or "students"]
    parts += [p for p in (filters.school or filters.state, filters.coordinator) if p]
    if filters.klass is not None:
        parts.append(class_label(filters.klass))
    name = " - ".join(parts)
    # A BOM, so Excel opens it as UTF-8 and Tamil or Hindi names survive.
    return f"{name}.csv", ("﻿" + buffer.getvalue()).encode("utf-8")


async def find_students(
    db: AsyncSession, evaluation_id: uuid.UUID, q: str, *, limit: int = 20
) -> list[tuple[Student, int]]:
    """The assign picker's search: a short list by name, REG NO or school."""
    rows, _total = await list_students(
        db, evaluation_id, StudentFilters(q=q), sort="name", page=1, page_size=limit
    )
    return rows


# ------------------------------------------------------------------ rematch


async def rematch_loose(db: AsyncSession, evaluation: Evaluation) -> int:
    """Match sheets whose label names a student only now in the master.

    Called by the master import, after its rows are flushed and before it
    commits, so a dry run reports what would match and then rolls it back.

    Each such sheet becomes that student's submission, as the reader would
    have made it. A student's file, named with a register number that is
    only now in the master, becomes one submission with all its loose
    pages. In a labelled bundle's handwriting, the unlabelled pages that
    followed the sheet in the scan -- loose because the unknown label closed
    the open entry -- join it too, up to the next page that is not one of
    them.
    """
    loose = list(
        (
            await db.execute(
                select(Sheet)
                .where(
                    Sheet.evaluation_id == evaluation.id,
                    Sheet.entry_id.is_(None),
                    Sheet.reading == Reading.UNKNOWN_STUDENT.value,
                    Sheet.reg_no.is_not(None),
                )
                .order_by(Sheet.batch_id, Sheet.page_number)
                .with_for_update()
            )
        ).scalars()
    )
    if not loose:
        return 0

    wanted = {sheet.reg_no.lower() for sheet in loose if sheet.reg_no}
    students = {
        s.reg_no.lower(): s
        for s in (
            await db.execute(
                select(Student)
                .where(
                    Student.evaluation_id == evaluation.id,
                    func.lower(Student.reg_no).in_(wanted),
                )
                .with_for_update()
            )
        ).scalars()
    }
    if not students:
        return 0

    already = set(
        (
            await db.execute(
                select(Entry.student_id).where(
                    Entry.evaluation_id == evaluation.id,
                    Entry.student_id.in_([s.id for s in students.values()]),
                )
            )
        ).scalars()
    )

    by_name = set(
        (
            await db.execute(
                select(UploadBatch.id).where(
                    UploadBatch.id.in_({sheet.batch_id for sheet in loose}),
                    UploadBatch.match_by == MatchBy.FILENAME.value,
                )
            )
        ).scalars()
    )
    #: A student's file already given its submission in this pass.
    files: dict[uuid.UUID, Entry] = {}

    matched = 0
    for sheet in loose:
        student = students.get((sheet.reg_no or "").lower())
        if student is None:
            continue
        if sheet.batch_id in files:
            entry = files[sheet.batch_id]
            entry.sheet_count += 1
            sheet.reading = Reading.MATCHED.value
            sheet.student_id = student.id
            sheet.entry_id = entry.id
            sheet.joined_by = "filename"
            continue
        entry = Entry(
            evaluation_id=evaluation.id,
            student_id=student.id,
            folder_id=student.folder_id,
            batch_id=sheet.batch_id,
            sheet_count=1,
            duplicate=student.id in already,
        )
        db.add(entry)
        await db.flush()
        already.add(student.id)
        sheet.reading = Reading.MATCHED.value
        sheet.student_id = student.id
        sheet.entry_id = entry.id
        sheet.joined_by = "code"
        matched += 1
        if sheet.batch_id in by_name:
            sheet.joined_by = "filename"
            files[sheet.batch_id] = entry
            continue

        if evaluation.module == Module.HANDWRITING.value:
            following = (
                await db.execute(
                    select(Sheet)
                    .where(Sheet.batch_id == sheet.batch_id, Sheet.page_number > sheet.page_number)
                    .order_by(Sheet.page_number)
                )
            ).scalars()
            expected = sheet.page_number + 1
            for page in following:
                if (
                    page.page_number != expected
                    or page.entry_id is not None
                    or page.reading != Reading.NO_CODE.value
                ):
                    break
                page.entry_id = entry.id
                page.joined_by = "position"
                entry.sheet_count += 1
                expected += 1

    await db.flush()
    log.info("loose_sheets_rematched", evaluation_id=str(evaluation.id), matched=matched)
    return matched


# ------------------------------------------------------------------ helpers


async def _contest(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await db.get(Evaluation, evaluation_id)
    if evaluation is None:
        raise not_found("That contest")
    return evaluation


def _like(q: str) -> str:
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


__all__ = [
    "DEFAULT_PAGE_SIZE",
    "MAX_PAGE_SIZE",
    "CoordinatorRow",
    "SchoolRow",
    "StudentFilters",
    "Summary",
    "find_students",
    "list_students",
    "rematch_loose",
    "students_csv",
    "summary",
]
