"""QR labels for a contest's students (PT-010).

A label is stuck on the front sheet of each student's work before it is
scanned. Its QR code is what the intake (PT-012) reads to know whose sheet
it is, so the label is the join between paper and database.

**What the QR carries.** Every field of the master except the coordinator's
mobile, by the client's decision: a reader with a phone should be able to
tell whose sheet it is without the portal, and a mobile number on every
child's sheet is a number on a thousand pieces of paper. The format is
fixed and versioned so intake can refuse anything else::

    ES1|<REG NO>|<name>|<class>|<school>|<state>|<coordinator>

`ES1` first, so a code from some other system is recognised as not ours in
three characters. REG NO second, because it is the only field intake needs;
the rest is for people.

**What is printed.** A selection, not the whole contest: labels go out with
a coordinator's or a school's bundle, so they are printed per state, per
school and per coordinator, in any combination.

**The sheet.** A4 with 24 labels, 3 across and 8 down, at 63.5 x 33.9 mm --
the common Indian and Avery L7159 layout. The geometry is one dataclass so
a different sticker stock is a change of numbers, not of code.
"""

from __future__ import annotations

import math
import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from io import BytesIO
from typing import Any

import segno
import structlog
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas
from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.print_run import PrintRun
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.services import audit, classes
from extraschool_api.services.rubrics import class_label
from extraschool_api.services.student_sheets import read_class

log = structlog.get_logger()

QR_PREFIX = "ES1"

#: One PDF, one sitting at the printer. Measured at about 6 ms a label on a
#: laptop, so this is ~15 s here and longer on a Cloud Run CPU -- inside
#: Firebase Hosting's 60 s limit on a proxied request, with room. A
#: national contest is tens of thousands of students; the filters exist so
#: that nobody needs more than this at once.
MAX_LABELS = 2400  # 100 pages

MAX_COPIES = 4


@dataclass(frozen=True)
class SheetLayout:
    """Where the labels are on the page, in points."""

    columns: int
    rows: int
    label_width: float
    label_height: float
    left: float
    top: float
    column_gap: float
    row_gap: float

    @property
    def per_page(self) -> int:
        return self.columns * self.rows


#: A4, 24 per sheet, 63.5 x 33.9 mm. Avery L7159 and the generic packs
#: sold as "24 labels per sheet" share it.
A4_24 = SheetLayout(
    columns=3,
    rows=8,
    label_width=63.5 * mm,
    label_height=33.9 * mm,
    left=7.2 * mm,
    top=12.9 * mm,
    column_gap=2.5 * mm,
    row_gap=0,
)


@dataclass(frozen=True)
class LabelFilter:
    state: str | None = None
    school: str | None = None
    coordinator: str | None = None
    #: One student's label, reprinted: a lost or spoilt sticker.
    reg_no: str | None = None
    #: A class number: 10 is Class X, -2 is LKG.
    klass: int | None = None

    def as_dict(self) -> dict[str, str]:
        """What a print run records, and its file is named after, in words."""
        chosen = {
            key: value
            for key, value in vars(self).items()
            if value and key != "klass" and isinstance(value, str)
        }
        if self.klass is not None:
            chosen["class"] = class_label(self.klass)
        return chosen


# ------------------------------------------------------------------ choosing


def _where(evaluation_id: uuid.UUID, chosen: LabelFilter) -> list[Any]:
    """Case-insensitive equality, because the facets offer the stored
    spelling but a hand-typed URL may not."""
    clauses: list[Any] = [Student.evaluation_id == evaluation_id]
    if chosen.state:
        clauses.append(func.lower(Student.state) == chosen.state.lower())
    if chosen.school:
        clauses.append(func.lower(Student.school) == chosen.school.lower())
    if chosen.coordinator:
        clauses.append(func.lower(Student.coordinator) == chosen.coordinator.lower())
    if chosen.reg_no:
        clauses.append(func.lower(Student.reg_no) == chosen.reg_no.lower())
    if chosen.klass is not None:
        clauses.append(Student.grade.in_(classes.spellings(chosen.klass)))
    return clauses


@dataclass(frozen=True)
class Facet:
    name: str
    students: int
    state: str | None = None


@dataclass
class LabelSummary:
    students: int
    labels: int
    pages: int
    states: list[Facet]
    schools: list[Facet]
    coordinators: list[Facet]
    classes: list[classes.ClassCount]


async def _evaluation(db: AsyncSession, evaluation_id: uuid.UUID) -> Evaluation:
    evaluation = await db.get(Evaluation, evaluation_id)
    if evaluation is None:
        raise not_found("That contest")
    return evaluation


async def summary(
    db: AsyncSession, evaluation_id: uuid.UUID, chosen: LabelFilter, *, copies: int = 1
) -> LabelSummary:
    """What a download with this filter would contain, and the choices.

    Each list of choices is narrowed by the filters *above* it and not by
    its own: picking a school must still offer the other schools in that
    state, or the only way to change one's mind is to clear everything.
    """
    await _evaluation(db, evaluation_id)

    async def facet(column: Any, scope: LabelFilter, *, with_state: bool = False) -> list[Facet]:
        columns = [column, func.count()] + ([Student.state] if with_state else [])
        stmt = (
            select(*columns)
            .where(*_where(evaluation_id, scope), column.is_not(None))
            .group_by(column, *([Student.state] if with_state else []))
            .order_by(*([Student.state] if with_state else []), column)
        )
        rows = (await db.execute(stmt)).all()
        return [
            Facet(name=row[0], students=int(row[1]), state=row[2] if with_state else None)
            for row in rows
        ]

    count = (
        await db.execute(
            select(func.count()).select_from(Student).where(*_where(evaluation_id, chosen))
        )
    ).scalar_one()
    labels = count * copies
    return LabelSummary(
        students=count,
        labels=labels,
        pages=math.ceil(labels / A4_24.per_page),
        states=await facet(Student.state, LabelFilter()),
        schools=await facet(Student.school, LabelFilter(state=chosen.state), with_state=True),
        coordinators=await facet(
            Student.coordinator, LabelFilter(state=chosen.state, school=chosen.school)
        ),
        # Last in the row, so narrowed by everything before it.
        classes=classes.counted(
            (grade, n, 0)
            for grade, n in (
                await db.execute(
                    select(Student.grade, func.count())
                    .where(
                        *_where(
                            evaluation_id,
                            LabelFilter(
                                state=chosen.state,
                                school=chosen.school,
                                coordinator=chosen.coordinator,
                            ),
                        )
                    )
                    .group_by(Student.grade)
                )
            ).all()
        ),
    )


# ------------------------------------------------------------------- the QR

_UNSAFE = re.compile(r"[|\r\n\t]+")


def qr_payload(student: Student) -> str:
    """`ES1|REG NO|name|class|school|state|coordinator`.

    A pipe or a line break inside a field would move every field after it,
    so they become spaces. Nothing else is altered: the reader is a person
    as often as it is the intake.
    """
    fields = (
        student.reg_no,
        student.name,
        student.class_label,
        student.school,
        student.state,
        student.coordinator or "",
    )
    return "|".join([QR_PREFIX, *(_UNSAFE.sub(" ", value).strip() for value in fields)])


def parse_payload(text: str) -> dict[str, str] | None:
    """The inverse, for intake and for tests. None if it is not one of ours."""
    parts = text.split("|")
    if len(parts) != 7 or parts[0] != QR_PREFIX or not parts[1]:
        return None
    keys = ("reg_no", "name", "class_label", "school", "state", "coordinator")
    return dict(zip(keys, parts[1:], strict=True))


def qr_svg(student: Student) -> str:
    """The label's code as an SVG data URI, for the portal to show.

    The same payload and error level as the printed label, so what is on
    screen is what a scanner will read off the sticker.
    """
    return segno.make_qr(qr_payload(student), error="m", boost_error=False).svg_data_uri(
        scale=1, border=1, omitsize=True
    )


# ----------------------------------------------------------------- browsing

DEFAULT_PAGE_SIZE = 24
MAX_PAGE_SIZE = 96


def _like(q: str) -> str:
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


async def list_students(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    chosen: LabelFilter,
    *,
    q: str = "",
    page: int = 1,
    page_size: int = DEFAULT_PAGE_SIZE,
) -> tuple[list[Student], int]:
    """One page of the selection's students, in the order they print."""
    await _evaluation(db, evaluation_id)
    clauses = _where(evaluation_id, chosen)
    if q.strip():
        pattern = _like(q.strip())
        clauses.append(
            or_(
                Student.name.ilike(pattern, escape="\\"),
                Student.reg_no.ilike(pattern, escape="\\"),
                Student.school.ilike(pattern, escape="\\"),
            )
        )
    total = int(
        (await db.execute(select(func.count()).select_from(Student).where(*clauses))).scalar_one()
    )
    # Class in grade order (LKG before I before X), as the PDF sorts it.
    grades = (
        await db.execute(
            select(Student.grade).where(Student.evaluation_id == evaluation_id).distinct()
        )
    ).scalars()
    order: dict[str, int] = {}
    for grade in grades:
        klass = read_class(grade)
        order[grade] = klass.sort_key if klass else 99
    grade_order: Any = (
        case(*[(Student.grade == g, k) for g, k in order.items()], else_=99) if order else 99
    )
    rows = await db.execute(
        select(Student)
        .where(*clauses)
        .order_by(
            func.lower(Student.state),
            func.lower(Student.school),
            grade_order,
            func.coalesce(Student.section, ""),
            Student.reg_no,
        )
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return list(rows.scalars()), total


# ----------------------------------------------------------------- the page


def _sort_key(student: Student) -> tuple[str, str, int, str, str]:
    """State, school, class in grade order, section, REG NO.

    The order the sheets will be handled in: a coordinator peels a school's
    labels off in class order and sticks them on a pile sorted the same way.
    """
    klass = read_class(student.class_label)
    return (
        student.state.lower(),
        student.school.lower(),
        klass.sort_key if klass else 99,
        student.section or "",
        student.reg_no,
    )


def _lines(text: str, font: str, size: float, width: float, limit: int) -> list[str]:
    """Wrapped to the width, at most `limit` lines, the last ending in … if cut."""
    lines = simpleSplit(text, font, size, width) or [""]
    if len(lines) <= limit:
        return lines
    kept = lines[:limit]
    last = kept[-1]
    while last and stringWidth(last + "…", font, size) > width:
        last = last[:-1]
    kept[-1] = last.rstrip() + "…"
    return kept


def _draw_qr(pdf: Canvas, payload: str, x: float, y: float, size: float) -> None:
    """The code, drawn in module units under one scale transform.

    Measured, because labels come in thousands: reportlab's own QR widget
    draws every dark module as its own shape and a 4,800-label run did not
    finish in five minutes. Two things made the difference:

    * **A fixed mask.** segno otherwise tries all eight and scores each,
      which was four fifths of its time. Every reader handles any mask; the
      choice only nudges contrast, which a printed label has plenty of.
    * **Integer path operators, written once.** Each row's adjacent dark
      modules become one rectangle, in module units, and the transform
      scales the lot. reportlab formats every float it is given through a
      pure-Python fallback; whole numbers in one literal skip it.

    A one-module quiet zone inside `size`; the label's margin supplies the
    rest.
    """
    matrix = segno.make_qr(payload, error="m", mask=0, boost_error=False).matrix
    count = len(matrix)
    ops: list[str] = []
    for row_index, row in enumerate(matrix):
        # PDF's y runs upwards; the matrix's first row is the top.
        line = count - row_index
        column = 0
        while column < count:
            if row[column]:
                start = column
                while column < count and row[column]:
                    column += 1
                ops.append(f"{start + 1} {line} {column - start} 1 re")
            else:
                column += 1
    module = size / (count + 2)
    pdf.saveState()
    pdf.setFillGray(0)
    pdf.transform(module, 0, 0, module, x, y)
    pdf.addLiteral(" ".join([*ops, "f"]))
    pdf.restoreState()


def _draw_label(
    pdf: Canvas, student: Student, x: float, y: float, layout: SheetLayout, guides: bool
) -> None:
    """One label with its bottom-left corner at (x, y)."""
    w, h = layout.label_width, layout.label_height
    if guides:
        pdf.setStrokeGray(0.8)
        pdf.setLineWidth(0.3)
        pdf.roundRect(x, y, w, h, 2 * mm, stroke=1, fill=0)

    pad = 2.2 * mm
    qr_size = h - 2 * pad
    _draw_qr(pdf, qr_payload(student), x + pad, y + pad, qr_size)

    tx = x + pad + qr_size + 2 * mm
    width = x + w - pad - tx
    cursor = y + h - pad

    def write(text: str, font: str, size: float, limit: int, gray: float = 0) -> None:
        nonlocal cursor
        pdf.setFillGray(gray)
        pdf.setFont(font, size)
        for line in _lines(text, font, size, width, limit):
            cursor -= size * 1.12
            pdf.drawString(tx, cursor, line)
        cursor -= size * 0.25

    write(student.reg_no, "Helvetica-Bold", 9.5, 1)
    write(student.name, "Helvetica-Bold", 7.4, 2)
    write(f"Class {student.class_label}", "Helvetica", 6.6, 1, 0.15)
    write(student.school, "Helvetica", 5.9, 2, 0.25)
    tail = student.state + (f" · {student.coordinator}" if student.coordinator else "")
    write(tail, "Helvetica", 5.4, 1, 0.4)


def render(
    students: Sequence[Student],
    *,
    copies: int = 1,
    layout: SheetLayout = A4_24,
    guides: bool = False,
    title: str = "QR labels",
) -> tuple[bytes, int]:
    """The PDF, and how many pages it has."""
    buffer = BytesIO()
    pdf = Canvas(buffer, pagesize=A4, pageCompression=1)
    pdf.setTitle(title)
    pdf.setAuthor("ExtraSchool")
    _, page_height = A4

    labels = [student for student in students for _ in range(copies)]
    pages = max(1, math.ceil(len(labels) / layout.per_page))
    for index, student in enumerate(labels):
        slot = index % layout.per_page
        if slot == 0 and index > 0:
            pdf.showPage()
        column, row = slot % layout.columns, slot // layout.columns
        x = layout.left + column * (layout.label_width + layout.column_gap)
        top = page_height - layout.top - row * (layout.label_height + layout.row_gap)
        _draw_label(pdf, student, x, top - layout.label_height, layout, guides)
    pdf.showPage()
    pdf.save()
    return buffer.getvalue(), pages


async def print_labels(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    chosen: LabelFilter,
    *,
    printed_by: uuid.UUID,
    copies: int = 1,
    guides: bool = False,
) -> tuple[bytes, str]:
    """The PDF and a filename, logged as a print run."""
    evaluation = await _evaluation(db, evaluation_id)
    students = list(
        (await db.execute(select(Student).where(*_where(evaluation_id, chosen)))).scalars()
    )
    if not students:
        raise ProblemError(422, ErrorCode.UNPROCESSABLE, "No students match that selection.")
    if len(students) * copies > MAX_LABELS:
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            f"That is {len(students) * copies:,} labels; one file holds at most {MAX_LABELS:,}. "
            "Choose a state, school or coordinator to print in parts.",
        )

    students.sort(key=_sort_key)
    data, pages = render(
        students, copies=copies, guides=guides, title=f"{evaluation.name} — QR labels"
    )
    db.add(
        PrintRun(
            evaluation_id=evaluation_id,
            printed_by=printed_by,
            filters=chosen.as_dict(),
            students=len(students),
            copies=copies,
            pages=pages,
        )
    )
    audit.note(
        db,
        "labels.printed",
        evaluation_id=evaluation_id,
        target=" · ".join(chosen.as_dict().values()) or "Everyone",
        students=len(students),
        copies=copies,
        sheets=pages,
    )
    await db.commit()
    log.info(
        "labels_printed",
        evaluation_id=str(evaluation_id),
        students=len(students),
        copies=copies,
        pages=pages,
    )
    return data, _filename(evaluation, chosen)


def _filename(evaluation: Evaluation, chosen: LabelFilter) -> str:
    parts = [evaluation.name, *chosen.as_dict().values(), "labels"]
    slug = re.sub(r"[^a-z0-9]+", "-", "-".join(parts).lower()).strip("-")
    return f"{slug[:120]}.pdf"


@dataclass(frozen=True)
class RunRow:
    id: uuid.UUID
    created_at: Any
    printed_by: str | None
    filters: dict[str, str]
    students: int
    copies: int
    pages: int


async def recent_runs(db: AsyncSession, evaluation_id: uuid.UUID, limit: int = 20) -> list[RunRow]:
    rows = await db.execute(
        select(PrintRun, User.name)
        .outerjoin(User, User.id == PrintRun.printed_by)
        .where(PrintRun.evaluation_id == evaluation_id)
        .order_by(PrintRun.created_at.desc())
        .limit(limit)
    )
    return [
        RunRow(
            id=run.id,
            created_at=run.created_at,
            printed_by=name,
            filters=dict(run.filters),
            students=run.students,
            copies=run.copies,
            pages=run.pages,
        )
        for run, name in rows.all()
    ]


__all__ = [
    "A4_24",
    "MAX_COPIES",
    "MAX_LABELS",
    "QR_PREFIX",
    "LabelFilter",
    "LabelSummary",
    "SheetLayout",
    "list_students",
    "parse_payload",
    "print_labels",
    "qr_payload",
    "qr_svg",
    "recent_runs",
    "render",
    "summary",
]
