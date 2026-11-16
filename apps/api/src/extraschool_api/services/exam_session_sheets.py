"""The sessions report as a spreadsheet (PT-043).

Unlike word_sheets, this is export-only and has no importer to match. A
session is a record of something that happened on a laptop; there is no
sense in which an edited spreadsheet could be sent back, so the layout is
free to be the one a person would want to read -- headings in words,
durations in minutes, a column order that matches the screen.

Two sheets, because the two questions are different shapes. "Sessions" is
one row per contest and answers how many, how long, by whom. "Words" is one
row per word asked and answers which words came up and how often they were
replayed, which is the sheet somebody sorts to find the words that are too
hard.
"""

from __future__ import annotations

from datetime import UTC, datetime
from io import BytesIO
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

_HEADER_FILL = PatternFill("solid", fgColor="1F2937")
_HEADER_FONT = Font(color="FFFFFF", bold=True)

#: Column heading -> width, in the order they appear.
_SESSION_COLUMNS: dict[str, int] = {
    "Examiner": 28,
    "Email": 30,
    "Started": 20,
    "Ended": 20,
    "Minutes": 10,
    "Scope": 12,
    "Started at level": 16,
    "Words asked": 13,
    "Level 1": 9,
    "Level 2": 9,
    "Replays": 10,
    "Device": 20,
    "Session id": 38,
}

_WORD_COLUMNS: dict[str, int] = {
    "Session id": 38,
    "Examiner": 28,
    "Started": 20,
    "#": 6,
    "Word": 24,
    "Level": 8,
    "Replays": 10,
    "Asked at": 20,
    "Word list version": 18,
}


def _add_sheet(book: Workbook, title: str, columns: dict[str, int], *, first: bool) -> Any:
    sheet = book.active if first else book.create_sheet()
    sheet.title = title
    sheet.append(list(columns))

    for index, width in enumerate(columns.values(), start=1):
        cell = sheet.cell(row=1, column=index)
        cell.fill = _HEADER_FILL
        cell.font = _HEADER_FONT
        sheet.column_dimensions[get_column_letter(index)].width = width

    sheet.freeze_panes = "A2"
    return sheet


def _naive(value: datetime) -> datetime:
    """Excel has no concept of a timezone.

    openpyxl refuses a tz-aware datetime outright, and the alternative to
    stripping it is writing a string, which Excel will not sort as a date.
    Everything here is stored in UTC, so converting first and dropping the
    marker afterwards keeps the values comparable to each other -- which is
    all anybody does with these two columns.
    """
    return value.astimezone(UTC).replace(tzinfo=None)


def export(rows: list[Any], *, with_words: bool = False) -> bytes:
    """`SessionRow`s as a two-sheet workbook, in the order given.

    Takes the service's rows rather than ORM objects so the totals come from
    the same place the screen gets them. Recomputing them here would be a
    second implementation of the same counting, free to disagree with the
    first.
    """
    book = Workbook()
    sessions = _add_sheet(book, "Sessions", _SESSION_COLUMNS, first=True)
    # A flag rather than checking whether the relationship happens to be
    # loaded: reading it when it is not raises MissingGreenlet from inside
    # openpyxl, three frames from anything that mentions a database.
    words = _add_sheet(book, "Words", _WORD_COLUMNS, first=False) if with_words else None

    for row in rows:
        s = row.session
        examiner = s.examiner_user
        sessions.append(
            [
                examiner.name,
                examiner.email,
                _naive(s.started_at),
                _naive(s.ended_at),
                # Minutes, one decimal: a contest is tens of minutes, and
                # seconds in a spreadsheet column get summed into a number
                # nobody can read.
                round(row.duration_seconds / 60, 1),
                s.scope,
                s.started_level,
                row.words,
                row.level_1,
                row.level_2,
                row.plays,
                s.device_id,
                str(s.id),
            ]
        )

        if words is None:
            continue

        for word in s.words:
            words.append(
                [
                    str(s.id),
                    examiner.name,
                    _naive(s.started_at),
                    word.seq,
                    word.word,
                    word.level,
                    word.plays,
                    _naive(word.asked_at),
                    word.sync_version,
                ]
            )

    buffer = BytesIO()
    book.save(buffer)
    book.close()
    return buffer.getvalue()


def filename(prefix: str = "spell-bee-sessions") -> str:
    return f"{prefix}-{datetime.now(UTC).strftime('%Y-%m-%d')}.xlsx"


__all__ = ["export", "filename"]
