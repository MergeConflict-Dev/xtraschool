"""Question papers and their rubrics (PT-017).

A contest sets different papers to different classes -- in Doodles Derby,
crayons for LKG and UKG, water colour for Classes VII-VIII, acrylic for
IX-XII -- and each is marked on its own criteria, out of its own total. So a
contest has several papers, each covering a set of classes, and a class is
on one paper only. A student's sheet is marked on the paper of their class.

**Versions.** Saving a paper's criteria edits its current version in place
until that version has marked a sheet. After that the version is frozen and
saving makes the next one: the sheets marked on the old version are *stale*
-- counted, so the Setup screen can say "12 sheets were marked on version 1"
-- and are marked again only when somebody asks (PT-022). Nothing is
re-marked behind an organiser's back, because re-marking costs money.

A paper's name and classes are not versioned: they say which students it is
for, not how they are marked. Moving a class to another paper makes that
class's marked sheets stale there, which is the truth -- they were marked on
a different paper.

Everything that writes locks the contest row first, so two organisers saving
at once make version 2 and version 3, not two version 2s.
"""

from __future__ import annotations

import re
import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import any_, delete, distinct, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, conflict, not_found
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.intake import Entry
from extraschool_api.models.rubric import MAX_PAPER_NAME, AiResult, Rubric, RubricVersion
from extraschool_api.models.student import Student
from extraschool_api.services import audit
from extraschool_api.services.student_sheets import read_class

MAX_CRITERIA = 12
MAX_MARK = 100

_ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"]
_PRE_PRIMARY = {-3: "Pre-KG", -2: "LKG", -1: "UKG"}
#: The classes a paper can be set for, in school order.
CLASSES: list[int] = [-3, -2, -1, *range(1, 13)]


def class_label(key: int) -> str:
    return _PRE_PRIMARY.get(key) or f"Class {_ROMAN[key]}"


def class_key(grade: str) -> int | None:
    """The master's class text as a number: "VII", "7" and "7th" are all 7."""
    parts = read_class(grade)
    return parts.sort_key if parts else None


@dataclass(frozen=True)
class CriterionIn:
    name: str
    max: int
    guide: str = ""


@dataclass(frozen=True)
class PaperIn:
    name: str
    classes: list[int]
    criteria: list[CriterionIn]


def _c(name: str, top: int) -> CriterionIn:
    return CriterionIn(name, top)


#: The Doodles Derby Drawing Olympiad's evaluation criteria, as the client
#: sent them: one paper per group of classes. Loaded with one click on a new
#: drawing contest, and edited from there.
STANDARD_DRAWING: list[PaperIn] = [
    PaperIn(
        "LKG & UKG",
        [-2, -1],
        [
            _c("Neat colouring without crossing the outline", 2),
            _c("Colouring in the same direction", 2),
            _c("Using colours that match the given colours", 2),
            _c("Colouring without leaving gaps", 2),
            _c("Using crayons only", 2),
        ],
    ),
    PaperIn(
        "Classes I-III",
        [1, 2, 3],
        [
            _c("Proper tracing and joining", 2),
            _c("Colouring without leaving gaps", 2),
            _c("Colouring within the outline with proper use of colours", 2),
            _c("Colouring in the same direction", 2),
            _c("Using only a black colour pencil for outlining", 1),
            _c("Using crayons only for colouring", 1),
        ],
    ),
    PaperIn(
        "Class IV",
        [4],
        [
            _c("Neat drawing of the figure", 2),
            _c("Proper colouring without leaving gaps", 2),
            _c("Correct colour matching and use of crayons only", 2),
            _c("Using only a black colour pencil for outlining", 2),
            _c("Colouring in the same direction", 2),
        ],
    ),
    PaperIn(
        "Class V",
        [5],
        [
            _c("Use of normal pencils and colour pencils only", 2),
            _c("No use of paints", 2),
            _c("Proper shading and neat drawing", 2),
            _c("Colouring and shading in the same direction", 2),
            _c("Proper use of colours and colour matching", 2),
        ],
    ),
    PaperIn(
        "Class VI",
        [6],
        [
            _c("Use of pencils only", 2),
            _c("Proper shading", 2),
            _c("Highlights using an eraser only", 2),
            _c("No use of paints", 2),
            _c("Neat blending and shading", 2),
        ],
    ),
    PaperIn(
        "Classes VII-VIII · Water colour",
        [7, 8],
        [
            _c("Use only watercolours", 3),
            _c("No markers or sketch pens", 3),
            _c("Proper use of colours", 3),
            _c("Neat drawing and painting", 3),
            _c("Proper blending of colours", 3),
        ],
    ),
    PaperIn(
        "Classes IX-XII · Acrylic",
        [9, 10, 11, 12],
        [
            _c("Use only acrylic colours", 3),
            _c("No markers or sketch pens", 3),
            _c("Neat and smooth painting without smudges", 3),
            _c("Painting within the given box", 3),
            _c("Proper use and blending of colours", 3),
        ],
    ),
]

STANDARD: dict[str, list[PaperIn]] = {Module.DRAWING.value: STANDARD_DRAWING}


@dataclass
class PaperState:
    rubric: Rubric
    version: RubricVersion
    #: Students in the master whose class is on this paper.
    students: int = 0
    #: Sheets marked on the current version. Saving a change freezes it.
    scored: int = 0
    #: Sheets of this paper's classes whose marks are on another version.
    stale: int = 0


@dataclass
class ClassRow:
    key: int
    label: str
    students: int
    paper_id: uuid.UUID | None


@dataclass
class Overview:
    papers: list[PaperState]
    classes: list[ClassRow]
    #: A standard set exists for this module and no paper has been made yet.
    can_load_standard: bool = False


# ------------------------------------------------------------------ reading


async def overview(db: AsyncSession, evaluation_id: uuid.UUID) -> Overview:
    evaluation = await _contest(db, evaluation_id)
    grades = await _grades(db, evaluation_id)
    per_class: Counter[int] = Counter()
    for grade, n in grades.items():
        key = class_key(grade)
        if key is not None:
            per_class[key] += n

    rubrics = (await db.scalars(select(Rubric).where(Rubric.evaluation_id == evaluation_id))).all()
    papers = [await _state(db, evaluation_id, r, grades) for r in rubrics]
    papers.sort(key=lambda p: (min(p.rubric.classes), p.rubric.name))

    owner = {key: p.rubric.id for p in papers for key in p.rubric.classes}
    shown = sorted(set(CLASSES) - {-3} | set(per_class) | set(owner))
    classes = [ClassRow(k, class_label(k), per_class.get(k, 0), owner.get(k)) for k in shown]
    return Overview(
        papers=papers,
        classes=classes,
        can_load_standard=not papers and evaluation.module in STANDARD,
    )


async def paper(db: AsyncSession, evaluation_id: uuid.UUID, rubric_id: uuid.UUID) -> PaperState:
    rubric = await _rubric(db, evaluation_id, rubric_id)
    return await _state(db, evaluation_id, rubric, await _grades(db, evaluation_id))


async def versions(
    db: AsyncSession, evaluation_id: uuid.UUID, rubric_id: uuid.UUID
) -> list[tuple[RubricVersion, int]]:
    await _rubric(db, evaluation_id, rubric_id)
    scored = (
        select(AiResult.rubric_version_id, func.count().label("n"))
        .where(AiResult.evaluation_id == evaluation_id)
        .group_by(AiResult.rubric_version_id)
        .subquery()
    )
    rows = await db.execute(
        select(RubricVersion, func.coalesce(scored.c.n, 0))
        .outerjoin(scored, scored.c.rubric_version_id == RubricVersion.id)
        .where(RubricVersion.rubric_id == rubric_id)
        .order_by(RubricVersion.version.desc())
    )
    return [(version, int(n)) for version, n in rows.all()]


async def for_class(
    db: AsyncSession, evaluation_id: uuid.UUID, grade: str
) -> tuple[Rubric, RubricVersion] | None:
    """The paper a student of `grade` sits, and its current version."""
    key = class_key(grade)
    if key is None:
        return None
    rubric = await db.scalar(
        select(Rubric).where(Rubric.evaluation_id == evaluation_id, key == any_(Rubric.classes))
    )
    if rubric is None:
        return None
    return rubric, await _current(db, rubric.id)


# ------------------------------------------------------------------ writing


async def create(
    db: AsyncSession, evaluation_id: uuid.UUID, given: PaperIn, *, saved_by: uuid.UUID | None
) -> PaperState:
    await _open_locked(db, evaluation_id)
    rubric_id = await _create(db, evaluation_id, given, saved_by)
    audit.note(db, "paper.added", evaluation_id=evaluation_id, target=given.name)
    await db.commit()
    return await paper(db, evaluation_id, rubric_id)


async def _create(
    db: AsyncSession, evaluation_id: uuid.UUID, given: PaperIn, saved_by: uuid.UUID | None
) -> uuid.UUID:
    name, classes, criteria = await _validate(db, evaluation_id, given, rubric_id=None)
    rubric = Rubric(evaluation_id=evaluation_id, name=name, classes=classes)
    db.add(rubric)
    await db.flush()
    db.add(
        RubricVersion(
            rubric_id=rubric.id,
            evaluation_id=evaluation_id,
            version=1,
            criteria=criteria,
            saved_by=saved_by,
        )
    )
    await db.flush()
    return rubric.id


async def update(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    rubric_id: uuid.UUID,
    given: PaperIn,
    *,
    saved_by: uuid.UUID | None,
) -> tuple[PaperState, bool]:
    """Save a paper. Returns its state and whether a new version was made."""
    await _open_locked(db, evaluation_id)
    rubric = await _rubric(db, evaluation_id, rubric_id)
    name, classes, criteria = await _validate(db, evaluation_id, given, rubric_id=rubric.id)
    was_name, was_classes = rubric.name, list(rubric.classes)
    rubric.name = name
    rubric.classes = classes

    made = False
    version = await _current(db, rubric.id)
    criteria_changed = version.criteria != criteria
    if criteria_changed:
        if await _scored(db, version.id) == 0:
            version.criteria = criteria
            version.saved_by = saved_by
            version.updated_at = datetime.now(UTC)
        else:
            db.add(
                RubricVersion(
                    rubric_id=rubric.id,
                    evaluation_id=evaluation_id,
                    version=version.version + 1,
                    criteria=criteria,
                    saved_by=saved_by,
                )
            )
            made = True
    changed = {
        "name": [was_name, name] if was_name != name else None,
        "classes": [was_classes, list(classes)] if was_classes != list(classes) else None,
        "criteria": True if criteria_changed else None,
    }
    if any(value is not None for value in changed.values()):
        audit.note(
            db,
            "paper.changed",
            evaluation_id=evaluation_id,
            target=name,
            changed={key: value for key, value in changed.items() if value is not None},
            new_version=made or None,
        )
    await db.commit()
    return await paper(db, evaluation_id, rubric.id), made


async def remove(db: AsyncSession, evaluation_id: uuid.UUID, rubric_id: uuid.UUID) -> None:
    await _open_locked(db, evaluation_id)
    rubric = await _rubric(db, evaluation_id, rubric_id)
    marked = await db.scalar(
        select(
            exists().where(
                AiResult.rubric_version_id == RubricVersion.id,
                RubricVersion.rubric_id == rubric.id,
            )
        )
    )
    if marked:
        raise conflict(
            f"Sheets have been marked on “{rubric.name}”, so it cannot be removed. "
            "Change its criteria instead."
        )
    audit.note(db, "paper.removed", evaluation_id=evaluation_id, target=rubric.name)
    await db.execute(delete(Rubric).where(Rubric.id == rubric.id))
    await db.commit()


async def load_standard(
    db: AsyncSession, evaluation_id: uuid.UUID, *, saved_by: uuid.UUID | None
) -> Overview:
    evaluation = await _open_locked(db, evaluation_id)
    standard = STANDARD.get(evaluation.module)
    if standard is None:
        raise conflict("There is no standard set of papers for this kind of contest yet.")
    if await db.scalar(select(exists().where(Rubric.evaluation_id == evaluation_id))):
        raise conflict("This contest already has papers. Add or change them one at a time.")
    for given in standard:
        await _create(db, evaluation_id, given, saved_by)
    audit.note(
        db,
        "paper.standard_loaded",
        evaluation_id=evaluation_id,
        papers=[given.name for given in standard],
    )
    await db.commit()
    return await overview(db, evaluation_id)


# ------------------------------------------------------------------ helpers


async def _state(
    db: AsyncSession, evaluation_id: uuid.UUID, rubric: Rubric, grades: dict[str, int]
) -> PaperState:
    version = await _current(db, rubric.id)
    mine = [g for g in grades if class_key(g) in rubric.classes]
    return PaperState(
        rubric=rubric,
        version=version,
        students=sum(grades[g] for g in mine),
        scored=await _scored(db, version.id),
        stale=await _stale(db, evaluation_id, version.id, mine),
    )


async def _stale(
    db: AsyncSession, evaluation_id: uuid.UUID, version_id: uuid.UUID, grades: list[str]
) -> int:
    if not grades:
        return 0
    older = AiResult.__table__.alias("older")
    on_current = select(AiResult.id).where(
        AiResult.entry_id == older.c.entry_id, AiResult.rubric_version_id == version_id
    )
    count = await db.scalar(
        select(func.count(distinct(older.c.entry_id)))
        .select_from(older)
        .join(Entry, Entry.id == older.c.entry_id)
        .join(Student, Student.id == Entry.student_id)
        .where(
            older.c.evaluation_id == evaluation_id,
            Student.grade.in_(grades),
            ~exists(on_current),
        )
    )
    return int(count or 0)


async def _grades(db: AsyncSession, evaluation_id: uuid.UUID) -> dict[str, int]:
    rows = await db.execute(
        select(Student.grade, func.count())
        .where(Student.evaluation_id == evaluation_id)
        .group_by(Student.grade)
    )
    return {grade: int(n) for grade, n in rows.all()}


async def _current(db: AsyncSession, rubric_id: uuid.UUID) -> RubricVersion:
    version = await db.scalar(
        select(RubricVersion)
        .where(RubricVersion.rubric_id == rubric_id)
        .order_by(RubricVersion.version.desc())
        .limit(1)
    )
    assert version is not None, "a paper is always created with its first version"
    return version


async def _scored(db: AsyncSession, version_id: uuid.UUID) -> int:
    count = await db.scalar(
        select(func.count()).select_from(AiResult).where(AiResult.rubric_version_id == version_id)
    )
    return int(count or 0)


async def _validate(
    db: AsyncSession, evaluation_id: uuid.UUID, given: PaperIn, *, rubric_id: uuid.UUID | None
) -> tuple[str, list[int], list[dict[str, Any]]]:
    name = " ".join(given.name.split())
    if not name:
        raise _invalid("The paper needs a name.")
    if len(name) > MAX_PAPER_NAME:
        raise _invalid(f"Keep the paper's name under {MAX_PAPER_NAME} characters.")

    classes = sorted(set(given.classes))
    if not classes:
        raise _invalid(f"Choose the classes that sit “{name}”.")
    unknown = [k for k in classes if k not in CLASSES]
    if unknown:
        raise _invalid(f"{unknown[0]} is not a class.")

    others = (
        await db.scalars(
            select(Rubric).where(
                Rubric.evaluation_id == evaluation_id,
                *([Rubric.id != rubric_id] if rubric_id else []),
            )
        )
    ).all()
    for other in others:
        if other.name.casefold() == name.casefold():
            raise _invalid(f"There is already a paper called “{name}”.")
        clash = sorted(set(classes) & set(other.classes))
        if clash:
            raise _invalid(
                f"{class_label(clash[0])} already sits “{other.name}”. A class sits one paper."
            )

    if not given.criteria:
        raise _invalid("A paper needs at least one criterion.")
    if len(given.criteria) > MAX_CRITERIA:
        raise _invalid(f"At most {MAX_CRITERIA} criteria on a paper.")
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    keys: set[str] = set()
    for criterion in given.criteria:
        label = " ".join(criterion.name.split())
        if not label:
            raise _invalid("Every criterion needs a name.")
        if label.casefold() in seen:
            raise _invalid(f"“{label}” is on the paper twice.")
        seen.add(label.casefold())
        if not 1 <= criterion.max <= MAX_MARK:
            raise _invalid(f"“{label}” needs marks between 1 and {MAX_MARK}.")
        base = re.sub(r"[^a-z0-9]+", "_", label.casefold()).strip("_")[:40] or "criterion"
        key, n = base, 2
        while key in keys:
            key, n = f"{base}_{n}", n + 1
        keys.add(key)
        out.append(
            {
                "key": key,
                "name": label,
                "max": criterion.max,
                "guide": " ".join(criterion.guide.split()),
            }
        )
    return name, classes, out


def _invalid(detail: str) -> ProblemError:
    return ProblemError(422, ErrorCode.VALIDATION_FAILED, detail)


async def _contest(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await db.get(Evaluation, evaluation_id)
    if evaluation is None:
        raise not_found("That contest")
    return evaluation


async def _rubric(db: AsyncSession, evaluation_id: uuid.UUID, rubric_id: uuid.UUID) -> Rubric:
    rubric = await db.scalar(
        select(Rubric).where(Rubric.id == rubric_id, Rubric.evaluation_id == evaluation_id)
    )
    if rubric is None:
        raise not_found("That paper")
    return rubric


async def _open_locked(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await db.scalar(
        select(Evaluation).where(Evaluation.id == evaluation_id).with_for_update()
    )
    if evaluation is None:
        raise not_found("That contest")
    if evaluation.status != EvaluationStatus.OPEN.value:
        raise conflict(
            f"{evaluation.name} is {evaluation.status}. Reopen it to change how it is marked."
        )
    return evaluation
