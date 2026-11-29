"""Applying a student master to a contest (PT-006).

A master is applied, not replaced. Students are matched on registration
number, so uploading a corrected file updates the rows that changed and
adds the ones that are new; a student left out of the file is **kept** and
counted, never deleted. An upload that deleted by omission would turn the
first partial file -- one school's sheet sent ahead of the rest -- into the
loss of every other school's students, and those may already have sheets
scanned against them.

A row that cannot be read is skipped and named; the rest still apply. The
person fixes the named rows and uploads the file again, which changes
nothing for the rows already in and adds the ones that were refused.

`dry_run` is the same code path up to the commit, so the preview is made by
the code that does the work.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Literal

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.models.evaluation import Evaluation, EvaluationStatus
from extraschool_api.models.folder import Folder, FolderKind
from extraschool_api.models.student import Student
from extraschool_api.services import audit, reconcile
from extraschool_api.services import student_sheets as sheets

log = structlog.get_logger()

#: The report names every problem row, up to this many. A file whose every
#: row is wrong (the wrong sheet, usually) says so in its counts; a list of
#: sixty thousand identical complaints helps nobody.
MAX_REPORTED_ROWS = 500

Action = Literal["added", "updated", "unchanged", "rejected"]


@dataclass
class RowOutcome:
    row: int
    reg_no: str
    name: str
    action: Action
    reason: str | None = None
    warning: str | None = None


@dataclass
class MasterReport:
    dry_run: bool
    sheet: str
    sheets: list[str]
    added: int = 0
    updated: int = 0
    unchanged: int = 0
    rejected: int = 0
    warnings: int = 0
    #: Already in the contest and not in this file. Kept, and counted so the
    #: person can tell a partial file from a complete one.
    not_in_file: int = 0
    folders_added: int = 0
    #: Sheets uploaded before their student was in the master, matched now
    #: (reconcile.rematch_loose). On a dry run, how many would be.
    rematched: int = 0
    #: Rejected rows and rows with a warning, in sheet order.
    rows: list[RowOutcome] = field(default_factory=list)
    rows_truncated: bool = False


class _Folders:
    """The contest's tree, found or grown one level at a time.

    Loaded once and kept in memory: a master of thousands of rows names a
    few hundred folders, and looking each up per row would be a query per
    row. Names match case-insensitively, because "TAMIL NADU" and "Tamil
    Nadu" are one state and the unique index on folders agrees.
    """

    def __init__(self, db: AsyncSession, evaluation_id: uuid.UUID, folders: list[Folder]):
        self.db = db
        self.evaluation_id = evaluation_id
        self.by_key: dict[tuple[uuid.UUID | None, str], Folder] = {
            (folder.parent_id, folder.name.lower()): folder for folder in folders
        }
        self.added = 0

    async def child(
        self, parent: Folder | None, name: str, kind: FolderKind, sort_key: int = 0
    ) -> Folder:
        key = (parent.id if parent else None, name.lower())
        found = self.by_key.get(key)
        if found is not None:
            if kind == FolderKind.CLASS and found.sort_key != sort_key:
                # A class made by hand, or before sort keys existed, takes
                # its place in the order the first time a master names it.
                found.sort_key = sort_key
            return found

        folder = Folder(
            evaluation_id=self.evaluation_id,
            parent_id=parent.id if parent else None,
            name=name,
            kind=kind.value,
            depth=parent.depth + 1 if parent else 0,
            sort_key=sort_key,
            path="/",
        )
        self.db.add(folder)
        await self.db.flush()  # the id, which the path is made of
        folder.path = parent.child_path(folder.id) if parent else f"/{folder.id}/"
        self.by_key[key] = folder
        self.added += 1
        return folder

    async def place(self, row: sheets.ParsedStudent) -> Placement:
        """State → School → Class → Section, creating what is missing."""
        assert row.klass is not None  # only valid rows are placed
        state = await self.child(None, row.state, FolderKind.STATE)
        school = await self.child(state, row.school, FolderKind.SCHOOL)
        klass = await self.child(
            school, row.klass.folder_name, FolderKind.CLASS, row.klass.sort_key
        )
        leaf = (
            klass
            if row.klass.section is None
            else await self.child(klass, row.klass.section, FolderKind.SECTION)
        )
        return Placement(folder=leaf, state=state.name, school=school.name)


@dataclass(frozen=True)
class Placement:
    """Where a row landed, and the spellings its folders already use.

    The folder's spelling rather than the row's: "TAMIL NADU" and "Tamil
    Nadu" are one state, and a label should print it one way.
    """

    folder: Folder
    state: str
    school: str


_FIELDS = (
    "name",
    "class_label",
    "grade",
    "section",
    "school",
    "state",
    "coordinator",
    "coordinator_mobile",
    "folder_id",
)


def _values(row: sheets.ParsedStudent, placed: Placement) -> dict[str, object]:
    assert row.klass is not None
    return {
        "name": row.name,
        "class_label": row.class_label,
        "grade": row.klass.grade,
        "section": row.klass.section,
        "school": placed.school,
        "state": placed.state,
        "coordinator": row.coordinator,
        "coordinator_mobile": row.coordinator_mobile,
        "folder_id": placed.folder.id,
    }


async def _lock_open_contest(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    """The contest, locked for the length of the import.

    Two people uploading at once would each create "Tamil Nadu" and one of
    them would fail on the unique index half way through. The row lock
    makes the second wait for the first and then see its folders.
    """
    evaluation = (
        await db.execute(select(Evaluation).where(Evaluation.id == evaluation_id).with_for_update())
    ).scalar_one_or_none()
    if evaluation is None:
        raise not_found("That contest")
    if evaluation.status != EvaluationStatus.OPEN.value:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            f"{evaluation.name} is {evaluation.status}. Reopen it to change its students.",
        )
    return evaluation


async def import_master(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    data: bytes,
    *,
    sheet: str | None = None,
    dry_run: bool = False,
) -> MasterReport:
    evaluation = await _lock_open_contest(db, evaluation_id)
    parsed = sheets.parse(data, module=evaluation.module, sheet=sheet)
    report = MasterReport(dry_run=dry_run, sheet=parsed.sheet, sheets=parsed.sheets)

    existing_folders = list(
        (await db.execute(select(Folder).where(Folder.evaluation_id == evaluation_id))).scalars()
    )
    tree = _Folders(db, evaluation_id, existing_folders)
    students = {
        student.reg_no.lower(): student
        for student in (
            await db.execute(select(Student).where(Student.evaluation_id == evaluation_id))
        ).scalars()
    }
    seen: dict[str, int] = {}

    def note(outcome: RowOutcome) -> None:
        if outcome.action == "rejected" or outcome.warning:
            if len(report.rows) < MAX_REPORTED_ROWS:
                report.rows.append(outcome)
            else:
                report.rows_truncated = True

    try:
        for row in parsed.rows:
            outcome = RowOutcome(
                row=row.number,
                reg_no=row.reg_no,
                name=row.name,
                action="rejected",
                warning=row.warning,
            )
            key = row.reg_no.lower()
            if not row.ok:
                outcome.reason = row.error
            elif key in seen:
                # Two children given one number: the first keeps it and the
                # second is named, rather than one silently overwriting the
                # other.
                outcome.reason = f"REG NO {row.reg_no} is already used at row {seen[key]}."
            if outcome.reason is not None:
                report.rejected += 1
                note(outcome)
                continue
            seen[key] = row.number

            values = _values(row, await tree.place(row))
            student = students.get(key)
            if student is None:
                db.add(Student(evaluation_id=evaluation_id, reg_no=row.reg_no, **values))
                outcome.action = "added"
                report.added += 1
            elif any(getattr(student, name) != values[name] for name in _FIELDS):
                for name in _FIELDS:
                    setattr(student, name, values[name])
                outcome.action = "updated"
                report.updated += 1
            else:
                outcome.action = "unchanged"
                report.unchanged += 1
            if outcome.warning:
                report.warnings += 1
            note(outcome)

        report.not_in_file = sum(1 for key in students if key not in seen)
        report.folders_added = tree.added

        # Before the commit or rollback, so a dry run says what would match.
        await db.flush()
        report.rematched = await reconcile.rematch_loose(db, evaluation)

        if dry_run:
            await db.rollback()
        else:
            audit.note(
                db,
                "master.uploaded",
                evaluation_id=evaluation_id,
                target=parsed.sheet,
                added=report.added,
                updated=report.updated,
                rejected=report.rejected,
                folders_added=report.folders_added,
                rematched=report.rematched,
            )
            await db.commit()
    except BaseException:
        await db.rollback()
        raise

    log.info(
        "student_master_applied",
        evaluation_id=str(evaluation_id),
        dry_run=dry_run,
        added=report.added,
        updated=report.updated,
        rejected=report.rejected,
        folders_added=report.folders_added,
        rematched=report.rematched,
    )
    return report


async def counts_by_folder(db: AsyncSession, evaluation_id: uuid.UUID) -> dict[uuid.UUID, int]:
    """Students directly in each folder. The tree sums them upwards."""
    rows = await db.execute(
        select(Student.folder_id, func.count())
        .where(Student.evaluation_id == evaluation_id)
        .group_by(Student.folder_id)
    )
    return {row[0]: int(row[1]) for row in rows.all()}


async def count_in_folder(db: AsyncSession, folder_id: uuid.UUID) -> int:
    return (
        await db.execute(
            select(func.count()).select_from(Student).where(Student.folder_id == folder_id)
        )
    ).scalar_one()


__all__ = [
    "MAX_REPORTED_ROWS",
    "MasterReport",
    "RowOutcome",
    "count_in_folder",
    "counts_by_folder",
    "import_master",
]
