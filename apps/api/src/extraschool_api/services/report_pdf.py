"""The merged report as a PDF, to print or send (PT-033).

The same rows as the screen and the Excel export -- the filters are worked
out by ``report.report`` -- laid out on A4 landscape: the contest and the
filters in words at the top, the six figures, the tie note, then the
leaderboard with its header on every page. With Top N per class, state or
school, each group starts with its own heading, as on a notice board.

Drawn with reportlab, which the labels already use: no browser or system
fonts on the server. Helvetica covers the Latin names of the master; the
text is escaped, since Paragraph reads a little markup.

Built while the request waits. A view is capped at ``MAX_ROWS`` students --
a few hundred pages -- past which the screen asks for a narrower view or
the Excel export, rather than holding a request open for a minute.
"""

from __future__ import annotations

import io
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import (
    BaseDocTemplate,
    Frame,
    KeepTogether,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.services import runs
from extraschool_api.services.report import Filters, Kpis, Report, Row, report
from extraschool_api.services.rubrics import class_label

MAX_ROWS = 5_000
IST = ZoneInfo("Asia/Kolkata")

BRAND = colors.HexColor("#ea580c")
BRAND_SOFT = colors.HexColor("#fff1e8")
INK = colors.HexColor("#1c1917")
MUTED = colors.HexColor("#78716c")
RULE = colors.HexColor("#e7e5e4")
SUNK = colors.HexColor("#fafaf9")
GREEN = colors.HexColor("#065f46")
RED = colors.HexColor("#b91c1c")

PAGE = landscape(A4)
MARGIN = 12 * mm
TOP = 10 * mm
BOTTOM = 13 * mm

STATUS_SHORT = {
    "changed": "Changed",
    "accepted": "Checked",
    "confirmed": "Confirmed",
    "flagged": "For the organiser",
    "ai_only": "AI only",
}
SCOPE_HEADING = {"class": "Class", "state": "State", "school": "School"}

_cell = ParagraphStyle("cell", fontName="Helvetica", fontSize=7.4, leading=9, textColor=INK)
_cell_muted = ParagraphStyle("muted", parent=_cell, textColor=MUTED)
_cell_bold = ParagraphStyle("bold", parent=_cell, fontName="Helvetica-Bold")
_title = ParagraphStyle(
    "title", fontName="Helvetica-Bold", fontSize=17, leading=21, textColor=INK, spaceAfter=2
)
_sub = ParagraphStyle("sub", fontName="Helvetica", fontSize=9, leading=12, textColor=MUTED)
_showing = ParagraphStyle("showing", parent=_sub, textColor=INK, fontSize=9.5)
_note = ParagraphStyle("note", parent=_sub, textColor=INK, fontSize=8.5, leading=11)
_kpi_label = ParagraphStyle(
    "kpiLabel", fontName="Helvetica-Bold", fontSize=6.6, leading=8, textColor=MUTED
)
_kpi_value = ParagraphStyle(
    "kpiValue", fontName="Helvetica-Bold", fontSize=14, leading=17, textColor=INK
)
_group = ParagraphStyle(
    "group", fontName="Helvetica-Bold", fontSize=8.4, leading=10, textColor=BRAND
)

#: (heading, width in mm). Name and School wrap; the rest are short.
COLUMNS: list[tuple[str, float]] = [
    ("Rank", 10),
    ("REG NO", 20),
    ("Name", 40),
    ("Class", 15),
    ("School", 46),
    ("State", 23),
    ("Paper", 25),
    ("Final", 16),
    ("%", 12),
    ("AI", 18),
    ("Checked by", 24),
    ("Status", 24),
]
WIDTHS = [w * mm for _, w in COLUMNS]
NUMBERS = (0, 7, 8, 9)
QUIET = (1, 6, 10, 11)
AI_COL = 9
PAD = 3
CELL_FONT, CELL_SIZE = "Helvetica", 7.4
HEAD_SIZE = 6.6
HEAD_HEIGHT = 14
#: Rows per table. reportlab measures a table again each time it splits
#: across a page, so one table of thousands of rows is quadratic; short
#: tables one after another print the same and take a fraction as long.
CHUNK = 50


def _n(value: Decimal | float | int) -> str:
    """7.000 -> 7, 6.500 -> 6.5: marks as people write them."""
    text = f"{Decimal(value):f}"
    return text.rstrip("0").rstrip(".") if "." in text else text


def _p(text: str, style: ParagraphStyle = _cell) -> Paragraph:
    return Paragraph(escape(text), style)


def _pct(value: Decimal | None) -> str:
    return "-" if value is None else f"{_n(value.quantize(Decimal('0.1')))}%"


def _fit(text: str, column: int) -> str:
    """Shortened with an ellipsis to fit its column on one line."""
    room = WIDTHS[column] - 2 * PAD
    if stringWidth(text, CELL_FONT, CELL_SIZE) <= room:
        return text
    while text and stringWidth(text + "…", CELL_FONT, CELL_SIZE) > room:
        text = text[:-1]
    return text.rstrip() + "…"


def too_many(total: int) -> ProblemError:
    return ProblemError(
        422,
        ErrorCode.UNPROCESSABLE,
        f"A PDF holds up to {MAX_ROWS:,} students and this view has {total:,}. "
        "Narrow it with the filters or Top N, or use Export Excel.",
    )


def _kpis(k: Kpis) -> Table:
    spread = "-" if k.spread_pct is None else f"±{_n(k.spread_pct.quantize(Decimal('0.1')))}"
    figures = [
        ("STUDENTS", f"{k.students:,}"),
        ("AVERAGE", _pct(k.average_pct)),
        ("SPREAD", spread),
        ("HIGHEST", _pct(k.highest_pct)),
        ("TOP 5% FROM", _pct(k.top5_from_pct)),
        ("CHECKED BY A PERSON", f"{k.checked_by_person:,}"),
    ]
    width = (PAGE[0] - 2 * MARGIN) / len(figures)
    table = Table(
        [[[_p(label, _kpi_label), _p(value, _kpi_value)] for label, value in figures]],
        colWidths=[width] * len(figures),
    )
    table.setStyle(
        TableStyle(
            [
                ("BOX", (0, 0), (-1, -1), 0.6, RULE),
                ("LINEAFTER", (0, 0), (-2, -1), 0.6, RULE),
                ("BACKGROUND", (0, 0), (-1, -1), SUNK),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
            ]
        )
    )
    return table


def _scope_name(filters: Filters, row: Row) -> str:
    if filters.top_scope == "class":
        return "No class" if row.class_key is None else class_label(row.class_key)
    if filters.top_scope == "state":
        return row.state or "No state"
    return row.school or "No school"


def _cells(row: Row, rank: int) -> list[Any]:
    ai = _n(row.ai_total)
    if row.change:
        sign = "+" if row.change > 0 else "-"
        ai = f"{ai} ({sign}{_n(abs(row.change))})"
    return [
        str(rank),
        _fit(row.reg_no, 1),
        _p(row.student, _cell_bold),
        _fit(row.class_label, 3),
        _p(row.school),
        _fit(row.state, 5),
        _fit(row.paper, 6),
        f"{_n(row.total)} / {row.out_of}",
        _pct(row.pct),
        ai,
        _fit(row.checked_by or "", 10),
        _fit(STATUS_SHORT.get(row.status, row.status), 11),
    ]


_BASE: list[Any] = [
    ("FONT", (0, 0), (-1, -1), CELL_FONT, CELL_SIZE, 9),
    ("TEXTCOLOR", (0, 0), (-1, -1), INK),
    ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ("LEFTPADDING", (0, 0), (-1, -1), PAD),
    ("RIGHTPADDING", (0, 0), (-1, -1), PAD),
    ("TOPPADDING", (0, 0), (-1, -1), 3),
    ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ("LINEBELOW", (0, 0), (-1, -1), 0.3, RULE),
    ("FONT", (7, 0), (7, -1), "Helvetica-Bold", CELL_SIZE, 9),
    *[("ALIGN", (c, 0), (c, -1), "RIGHT") for c in NUMBERS],
    *[("TEXTCOLOR", (c, 0), (c, -1), MUTED) for c in QUIET],
]


def _chunk(rows: list[list[Any]], extra: list[Any]) -> Table:
    table = Table(rows, colWidths=WIDTHS)
    table.setStyle(TableStyle(_BASE + extra))
    return table


def _leaderboard(found: Report, filters: Filters) -> list[Table]:
    """The rows in short tables; the first starts with the column headings."""
    grouped = bool(filters.top_n) and filters.top_scope != "overall"
    tables: list[Table] = []
    rows: list[list[Any]] = [[h.upper() for h, _ in COLUMNS]]
    extra: list[Any] = [
        ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", HEAD_SIZE),
        ("TEXTCOLOR", (0, 0), (-1, 0), MUTED),
        ("LINEBELOW", (0, 0), (-1, 0), 0.8, INK),
    ]
    current: str | None = None
    striped = 0

    for row in found.rows:
        if len(rows) >= CHUNK:
            tables.append(_chunk(rows, extra))
            rows, extra = [], []
        if grouped:
            name = _scope_name(filters, row)
            if name != current:
                current = name
                at = len(rows)
                heading = f"{SCOPE_HEADING[filters.top_scope]}: {name}"
                rows.append([heading] + [""] * (len(COLUMNS) - 1))
                extra += [
                    ("SPAN", (0, at), (-1, at)),
                    ("BACKGROUND", (0, at), (-1, at), BRAND_SOFT),
                    ("FONT", (0, at), (-1, at), "Helvetica-Bold", 8.4),
                    ("TEXTCOLOR", (0, at), (-1, at), BRAND),
                    ("ALIGN", (0, at), (-1, at), "LEFT"),
                    ("TOPPADDING", (0, at), (-1, at), 5),
                ]
                striped = 0
        at = len(rows)
        rows.append(_cells(row, row.scope_rank if filters.top_n else row.rank))
        if striped % 2:
            extra.append(("BACKGROUND", (0, at), (-1, at), SUNK))
        if row.change:
            tone = GREEN if row.change > 0 else RED
            extra.append(("TEXTCOLOR", (AI_COL, at), (AI_COL, at), tone))
        striped += 1
    if rows:
        tables.append(_chunk(rows, extra))
    return tables


def _headings(canvas: Canvas, doc: Any) -> None:
    """The column headings at the top of every page after the first."""
    top = PAGE[1] - TOP
    canvas.saveState()
    canvas.setFont("Helvetica-Bold", HEAD_SIZE)
    canvas.setFillColor(MUTED)
    x = MARGIN
    for column, (heading, _) in enumerate(COLUMNS):
        width = WIDTHS[column]
        if column in NUMBERS:
            canvas.drawRightString(x + width - PAD, top - 9, heading.upper())
        else:
            canvas.drawString(x + PAD, top - 9, heading.upper())
        x += width
    canvas.setStrokeColor(INK)
    canvas.setLineWidth(0.8)
    canvas.line(MARGIN, top - HEAD_HEIGHT + 1, PAGE[0] - MARGIN, top - HEAD_HEIGHT + 1)
    canvas.restoreState()


class _Numbered(Canvas):
    """Draws "page x of y" once the last page is known."""

    footer_left = ""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._pages: list[dict[str, Any]] = []

    def showPage(self) -> None:
        self._pages.append(dict(self.__dict__))
        self._startPage()

    def save(self) -> None:
        total = len(self._pages)
        for state in self._pages:
            self.__dict__.update(state)
            self.setFont("Helvetica", 7.5)
            self.setFillColor(MUTED)
            self.drawString(MARGIN, 7 * mm, self.footer_left)
            self.drawRightString(PAGE[0] - MARGIN, 7 * mm, f"Page {self._pageNumber} of {total}")
            self.setStrokeColor(BRAND)
            self.setLineWidth(2)
            self.line(MARGIN, PAGE[1] - 6 * mm, PAGE[0] - MARGIN, PAGE[1] - 6 * mm)
            super().showPage()
        super().save()


async def report_pdf(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    filters: Filters,
    *,
    describe: str,
    by: str,
    now: datetime | None = None,
) -> tuple[str, bytes]:
    """The report as filtered, every row, ready to print."""
    contest = await runs._contest(db, evaluation_id)
    found = await report(db, evaluation_id, filters, page_size=MAX_ROWS + 1)
    if found.total > MAX_ROWS:
        raise too_many(found.total)

    when = (now or datetime.now(IST)).astimezone(IST)
    stamp = f"{when.day} {when:%b %Y, %H:%M} IST"
    module = getattr(contest.module, "value", contest.module)

    story: list[Any] = [
        _p(f"{contest.name} - merged report", _title),
        _p(f"{str(module).title()} · {contest.year} · generated {stamp} by {by}", _sub),
        Spacer(1, 5),
        Paragraph(
            f"<b>Showing:</b> {escape(describe or 'everyone marked')}"
            f" · {found.total:,} {'student' if found.total == 1 else 'students'}",
            _showing,
        ),
        Spacer(1, 8),
        _kpis(found.kpis),
        Spacer(1, 6),
    ]
    notes = [
        "Students are compared by percentage, since papers have different totals."
        " Final marks are a person's where the human check changed them, else the AI's;"
        " the AI column shows any change in brackets."
    ]
    if found.tied_groups:
        groups = "group holds" if found.tied_groups == 1 else "groups hold"
        notes.append(
            f"{found.tied_groups} {groups} more than {filters.top_n}: a tie at the cut-off"
            " keeps everyone in it."
        )
    if found.not_marked:
        noun = "submission is" if found.not_marked == 1 else "submissions are"
        notes.append(f"{found.not_marked:,} {noun} not marked yet and not in this report.")
    story += [_p(" ".join(notes), _note), Spacer(1, 8)]
    if found.rows:
        story += _leaderboard(found, filters)
    else:
        story.append(KeepTogether([_p("No student matches these filters.", _note)]))

    buffer = io.BytesIO()
    footer = f"{contest.name} · merged report · {stamp}"

    class Numbered(_Numbered):
        footer_left = footer

    width = PAGE[0] - 2 * MARGIN
    height = PAGE[1] - TOP - BOTTOM
    first = Frame(MARGIN, BOTTOM, width, height, 0, 0, 0, 0, id="first")
    later = Frame(MARGIN, BOTTOM, width, height - HEAD_HEIGHT, 0, 0, 0, 0, id="later")
    document = BaseDocTemplate(
        buffer,
        pagesize=PAGE,
        title=f"{contest.name} - merged report",
        author="ExtraSchool",
        pageTemplates=[
            PageTemplate(id="first", frames=[first], autoNextPageTemplate="later"),
            PageTemplate(id="later", frames=[later], onPage=_headings),
        ],
    )
    document.build(story, canvasmaker=Numbered)
    return f"{contest.name} merged report.pdf", buffer.getvalue()


__all__ = ["MAX_ROWS", "report_pdf", "too_many"]
