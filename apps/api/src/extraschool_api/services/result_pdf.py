"""One student's result as a PDF, from the Analytical report.

The same final marks as the screen -- the person's where the human check
changed them, else the AI's -- criterion by criterion, with the total, the
percentage and the rank. One A4 page to hand to a parent or a school.

Drawn with reportlab like the merged report, so it needs no browser or
system fonts on the server.
"""

from __future__ import annotations

import io
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import conflict, not_found
from extraschool_api.models.intake import Entry
from extraschool_api.models.student import Student
from extraschool_api.services import runs
from extraschool_api.services.report_pdf import BRAND, INK, IST, MUTED, RULE, SUNK, _n, _p
from extraschool_api.services.results import STATUS_WORDS, RankBy, results

MARGIN = 18 * mm

_title = ParagraphStyle(
    "title", fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=INK, spaceAfter=2
)
_sub = ParagraphStyle("sub", fontName="Helvetica", fontSize=9.5, leading=13, textColor=MUTED)
_label = ParagraphStyle("label", fontName="Helvetica-Bold", fontSize=7, leading=9, textColor=MUTED)
_value = ParagraphStyle("value", fontName="Helvetica", fontSize=10, leading=13, textColor=INK)
_big = ParagraphStyle("big", fontName="Helvetica-Bold", fontSize=18, leading=22, textColor=INK)
_cell = ParagraphStyle("cell", fontName="Helvetica", fontSize=10, leading=13, textColor=INK)
_note = ParagraphStyle("note", fontName="Helvetica", fontSize=8.5, leading=11, textColor=MUTED)


def _pct(total: Decimal, out_of: int) -> str:
    if not out_of:
        return "-"
    return f"{_n((total * 100 / out_of).quantize(Decimal('0.1')))}%"


def _rank_in(rank_in: str) -> str:
    return "across the paper" if rank_in == "the paper" else f"in {rank_in}"


async def result_pdf(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    entry_id: uuid.UUID,
    *,
    rank_by: RankBy = "class",
    by: str,
    now: datetime | None = None,
) -> tuple[str, bytes]:
    """One student's final marks on their paper, ready to print."""
    contest = await runs._contest(db, evaluation_id)
    entry = await db.get(Entry, entry_id)
    if entry is None or entry.evaluation_id != evaluation_id:
        raise not_found("That submission")
    student = await db.get(Student, entry.student_id)
    assert student is not None
    paper = (await runs._papers_by_grade(db, evaluation_id)).get(student.grade)
    if paper is None:
        raise conflict(f"No question paper is set for {student.class_label}.")
    found = await results(
        db, evaluation_id, paper_id=paper.rubric_id, rank_by=rank_by, entry_id=entry_id
    )
    if not found.rows:
        raise conflict(
            f"{student.name} has no final marks on {paper.name} yet. Mark them on Evaluate first."
        )
    row = found.rows[0]

    when = (now or datetime.now(IST)).astimezone(IST)
    stamp = f"{when.day} {when:%b %Y, %H:%M} IST"
    # The frame keeps 6 points inside the margins on each side.
    width = A4[0] - 2 * MARGIN - 12

    details = Table(
        [
            [_p(label, _label) for label in ("REG NO", "CLASS", "SCHOOL", "STATE")],
            [
                _p(row.reg_no, _value),
                _p(row.class_label, _value),
                _p(row.school, _value),
                _p(row.state, _value),
            ],
        ],
        colWidths=[width * f for f in (0.18, 0.14, 0.46, 0.22)],
    )
    details.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 1),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 1),
            ]
        )
    )

    figures = [
        ("TOTAL", f"{_n(row.total)} / {found.out_of}"),
        ("PERCENTAGE", _pct(row.total, found.out_of)),
        ("RANK", f"{row.rank} {_rank_in(row.rank_in)}"),
    ]
    headline = Table(
        [[[_p(label, _label), _p(value, _big)] for label, value in figures]],
        colWidths=[width / 3] * 3,
    )
    headline.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.6, RULE),
                ("LINEAFTER", (0, 0), (-2, -1), 0.6, RULE),
                ("BACKGROUND", (0, 0), (-1, -1), SUNK),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 10),
            ]
        )
    )

    rows: list[list[Any]] = [["CRITERION", "MARK", "OUT OF"]]
    for column in found.columns:
        rows.append([_p(column.name, _cell), _n(row.marks[column.key]), str(column.max)])
    rows.append(["Total", _n(row.total), str(found.out_of)])
    last = len(rows) - 1
    marks = Table(rows, colWidths=[width * 0.64, width * 0.18, width * 0.18], repeatRows=1)
    marks.setStyle(
        TableStyle(
            [
                ("FONT", (0, 0), (-1, -1), "Helvetica", 10, 13),
                ("TEXTCOLOR", (0, 0), (-1, -1), INK),
                ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 7.5),
                ("TEXTCOLOR", (0, 0), (-1, 0), MUTED),
                ("LINEBELOW", (0, 0), (-1, 0), 0.8, INK),
                ("LINEBELOW", (0, 1), (-1, last - 1), 0.3, RULE),
                ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
                ("FONT", (1, 1), (1, last - 1), "Helvetica-Bold", 10, 13),
                ("TEXTCOLOR", (2, 1), (2, last - 1), MUTED),
                ("LINEABOVE", (0, last), (-1, last), 0.8, INK),
                ("FONT", (0, last), (-1, last), "Helvetica-Bold", 11, 14),
                ("BACKGROUND", (0, last), (-1, last), SUNK),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )

    version = f" · version {found.version}" if found.version and found.version > 1 else ""
    story: list[Any] = [
        _p(row.student, _title),
        _p(f"{contest.name} · {paper.name}{version}", _sub),
        Spacer(1, 12),
        details,
        Spacer(1, 14),
        headline,
        Spacer(1, 16),
        marks,
        Spacer(1, 10),
        _p(f"{STATUS_WORDS[row.status]}.", _note),
    ]

    footer = f"{contest.name} · analytical report · generated {stamp} by {by}"

    def page(canvas: Canvas, _doc: Any) -> None:
        canvas.saveState()
        canvas.setStrokeColor(BRAND)
        canvas.setLineWidth(2)
        canvas.line(MARGIN, A4[1] - 10 * mm, A4[0] - MARGIN, A4[1] - 10 * mm)
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(MUTED)
        canvas.drawString(MARGIN, 9 * mm, footer)
        canvas.restoreState()

    buffer = io.BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=MARGIN,
        rightMargin=MARGIN,
        topMargin=18 * mm,
        bottomMargin=18 * mm,
        title=f"{row.student} - {contest.name}",
        author="ExtraSchool",
    )
    document.build(story, onFirstPage=page, onLaterPages=page)
    return f"{row.reg_no} {row.student} result.pdf", buffer.getvalue()


__all__ = ["result_pdf"]
