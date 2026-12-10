"""Global search (PT-034): one box, everything a person may see.

Four groups, each a few rows long -- this is for jumping to a thing, not for
browsing; every group's own screen has the full list:

- **contests** by name or theme.
- **students** by name or registration number, with how far their
  submission has got (no sheets, sheets in, marked, checked). A student is
  where a submission is found: "ADW1001" typed into the box is the entry.
  Not by school: "school" would list six children picked at random from
  every school with the word in its name, which is what the schools group
  is for.
- **schools**, so "kendriya" finds the 300 children of one school as one
  row, not as the first six of them.
- **words**, for whoever may read the Spell Bee word list.

**Who sees what.** Contests follow `visible_to`, the rule the contest list
uses. Students and schools need entries:read *in that contest* -- a judge
brought in for one contest can find its children and nobody else's. Words
need words:read granted platform-wide, since words belong to no contest.

**Speed.** Each group is one indexed query: trigram GIN indexes on the
student name, school and registration number (migration 0027), and on the
word (0003). The contests table is tens of rows.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import case, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.filters import like_escape
from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.intake import Entry
from extraschool_api.models.review import MarkReview
from extraschool_api.models.rubric import AiResult
from extraschool_api.models.student import Student
from extraschool_api.models.word import Word
from extraschool_api.repositories import evaluations as contests_repo
from extraschool_api.security.permissions import Permission

#: Rows per group. One more is fetched to know whether there are others.
LIMIT = 6
#: Shorter than this matches half the database and helps nobody.
MIN_LENGTH = 2
MAX_LENGTH = 100

Progress = Literal["no_sheets", "sheets_in", "marked", "checked"]


@dataclass(frozen=True)
class ContestHit:
    id: uuid.UUID
    name: str
    year: int
    module: str
    status: str
    theme: str | None


@dataclass(frozen=True)
class StudentHit:
    id: uuid.UUID
    reg_no: str
    name: str
    class_label: str
    school: str
    evaluation_id: uuid.UUID
    contest: str
    module: str
    year: int
    entry_id: uuid.UUID | None
    progress: Progress


@dataclass(frozen=True)
class SchoolHit:
    school: str
    state: str
    students: int
    evaluation_id: uuid.UUID
    contest: str
    year: int


@dataclass(frozen=True)
class WordHit:
    id: uuid.UUID
    word: str
    level: int
    class_number: int | None
    scope: str


@dataclass(frozen=True)
class Group[T]:
    rows: list[T]
    #: There are more than `rows`; the group's own screen has them.
    more: bool


@dataclass(frozen=True)
class Found:
    contests: Group[ContestHit]
    students: Group[StudentHit]
    schools: Group[SchoolHit]
    words: Group[WordHit]


def _group[T](rows: list[T]) -> Group[T]:
    return Group(rows=rows[:LIMIT], more=len(rows) > LIMIT)


async def search(db: AsyncSession, user_id: uuid.UUID, q: str) -> Found:
    term = " ".join(q.split())[:MAX_LENGTH]
    if len(term) < MIN_LENGTH:
        empty: Group[Any] = Group(rows=[], more=False)
        return Found(contests=empty, students=empty, schools=empty, words=empty)

    contests = await contests_repo.where_allowed(db, user_id, Permission.EVALUATIONS_READ)
    children = await contests_repo.where_allowed(db, user_id, Permission.ENTRIES_READ)
    words = await contests_repo.where_allowed(db, user_id, Permission.WORDS_READ)

    like = f"%{like_escape(term)}%"
    starts = f"{like_escape(term)}%"
    return Found(
        contests=_group(await _contests(db, like, starts, contests)),
        students=_group(await _students(db, term, like, starts, children)),
        schools=_group(await _schools(db, like, starts, children)),
        # Words belong to no contest, so only a platform-wide grant reads them.
        words=_group(await _words(db, like, starts) if words is None else []),
    )


def _within(column: Any, allowed: set[uuid.UUID] | None) -> list[Any]:
    """Nothing, for a global grant; otherwise the contests the grant names."""
    return [] if allowed is None else [column.in_(allowed)]


async def _contests(
    db: AsyncSession, like: str, starts: str, allowed: set[uuid.UUID] | None
) -> list[ContestHit]:
    if allowed is not None and not allowed:
        return []
    rows = await db.scalars(
        select(Evaluation)
        .where(
            or_(
                Evaluation.name.ilike(like, escape="\\"),
                Evaluation.theme.ilike(like, escape="\\"),
            ),
            *_within(Evaluation.id, allowed),
        )
        .order_by(
            case((Evaluation.name.ilike(starts, escape="\\"), 0), else_=1),
            # This year's before last year's: the one being worked on.
            Evaluation.year.desc(),
            Evaluation.name,
        )
        .limit(LIMIT + 1)
    )
    return [
        ContestHit(
            id=e.id, name=e.name, year=e.year, module=e.module, status=e.status, theme=e.theme
        )
        for e in rows
    ]


async def _students(
    db: AsyncSession, term: str, like: str, starts: str, allowed: set[uuid.UUID] | None
) -> list[StudentHit]:
    if allowed is not None and not allowed:
        return []
    # A student's submission: the first one, if a duplicate came in too.
    entry = (
        select(Entry.id)
        .where(Entry.student_id == Student.id)
        .order_by(Entry.duplicate, Entry.created_at)
        .limit(1)
        .scalar_subquery()
    )
    checked = exists().where(MarkReview.entry_id == Entry.id, Entry.student_id == Student.id)
    marked = exists().where(AiResult.entry_id == Entry.id, Entry.student_id == Student.id)
    has_entry = exists().where(Entry.student_id == Student.id)
    progress = case(
        (checked, "checked"),
        (marked, "marked"),
        (has_entry, "sheets_in"),
        else_="no_sheets",
    )
    rows = await db.execute(
        select(
            Student,
            Evaluation.name,
            Evaluation.module,
            Evaluation.year,
            entry.label("entry_id"),
            progress.label("progress"),
        )
        .join(Evaluation, Evaluation.id == Student.evaluation_id)
        .where(
            or_(
                Student.name.ilike(like, escape="\\"),
                Student.reg_no.ilike(like, escape="\\"),
            ),
            *_within(Student.evaluation_id, allowed),
        )
        .order_by(
            case(
                # The registration number typed in full is that student.
                (func.lower(Student.reg_no) == term.lower(), 0),
                (Student.name.ilike(starts, escape="\\"), 1),
                else_=2,
            ),
            Evaluation.year.desc(),
            Student.name,
        )
        .limit(LIMIT + 1)
    )
    return [
        StudentHit(
            id=student.id,
            reg_no=student.reg_no,
            name=student.name,
            class_label=student.class_label,
            school=student.school,
            evaluation_id=student.evaluation_id,
            contest=contest,
            module=module,
            year=year,
            entry_id=entry_id,
            progress=state,
        )
        for student, contest, module, year, entry_id, state in rows.all()
    ]


async def _schools(
    db: AsyncSession, like: str, starts: str, allowed: set[uuid.UUID] | None
) -> list[SchoolHit]:
    if allowed is not None and not allowed:
        return []
    count = func.count().label("students")
    rows = await db.execute(
        select(
            Student.school,
            Student.state,
            count,
            Student.evaluation_id,
            Evaluation.name,
            Evaluation.year,
        )
        .join(Evaluation, Evaluation.id == Student.evaluation_id)
        .where(Student.school.ilike(like, escape="\\"), *_within(Student.evaluation_id, allowed))
        .group_by(
            Student.school, Student.state, Student.evaluation_id, Evaluation.name, Evaluation.year
        )
        .order_by(
            case((Student.school.ilike(starts, escape="\\"), 0), else_=1),
            Evaluation.year.desc(),
            count.desc(),
            Student.school,
        )
        .limit(LIMIT + 1)
    )
    return [
        SchoolHit(
            school=school,
            state=state,
            students=students,
            evaluation_id=evaluation_id,
            contest=contest,
            year=year,
        )
        for school, state, students, evaluation_id, contest, year in rows.all()
    ]


async def _words(db: AsyncSession, like: str, starts: str) -> list[WordHit]:
    rows = await db.scalars(
        select(Word)
        .where(Word.word.ilike(like, escape="\\"), Word.deleted_at.is_(None))
        .order_by(
            case((Word.word.ilike(starts, escape="\\"), 0), else_=1),
            func.length(Word.word),
            Word.word,
        )
        .limit(LIMIT + 1)
    )
    return [
        WordHit(id=w.id, word=w.word, level=w.level, class_number=w.class_number, scope=w.scope)
        for w in rows
    ]


__all__ = ["LIMIT", "MIN_LENGTH", "Found", "search"]
