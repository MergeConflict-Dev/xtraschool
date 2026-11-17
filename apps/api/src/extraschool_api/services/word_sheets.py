"""Reading and writing the word list as Excel (PT-048).

The word list is maintained in a spreadsheet by the people who own it, not in
a web form. That is not a limitation to work around; it is the actual
workflow, and the import has to survive what a real spreadsheet looks like
after three people have edited it.

So the reader is deliberately forgiving about everything that does not change
meaning, and completely unforgiving about everything that does:

* **Headers are matched loosely.** "Word", "word", "WORD ", "Term" and
  "Spelling" are the same column. Somebody will rename it, and failing the
  whole import because a header gained a capital letter wastes an afternoon
  for no safety.
* **Columns may be in any order**, and extra columns are ignored. An export
  that has been annotated with "checked by" is still a valid import.
* **Values are trimmed and collapsed**, because a trailing space in a cell is
  invisible and would otherwise create a second copy of a word.
* **Every rejection names its row and its reason.** A report saying "17 rows
  failed" is not actionable; "row 23: Level 2 words need a meaning" is.

Nothing here writes to the database. The service decides what to do with the
parsed rows, and `dry_run` is the same code path right up to the commit --
which is the only way a preview is worth trusting.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from io import BytesIO
from typing import Any

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from extraschool_api.models.word import (
    MAX_CLASS,
    MAX_MEANING_LENGTH,
    MAX_PHONETIC_LENGTH,
    MAX_WORD_LENGTH,
    MIN_CLASS,
    Scope,
)

#: Every spelling of a header that means the same column. Compared after
#: lowercasing and stripping everything that is not a letter, so "Word (en-GB)"
#: and "word_en_gb" both land on "wordengb" -- which is why the aliases below
#: are written without spaces or punctuation.
HEADER_ALIASES: dict[str, str] = {
    "word": "word",
    "words": "word",
    "term": "word",
    "spelling": "word",
    "meaning": "meaning",
    "meanings": "meaning",
    "definition": "meaning",
    "description": "meaning",
    "level": "level",
    "lvl": "level",
    "difficulty": "level",
    "class": "class_number",
    "classes": "class_number",
    "classnumber": "class_number",
    "class_number": "class_number",
    "std": "class_number",
    "standard": "class_number",
    "grade": "class_number",
    "year": "class_number",
    "scope": "scope",
    "list": "scope",
    "contest": "scope",
    "category": "scope",
    # The national first round shows this instead of playing the word. The
    # aliases are what people actually type at the top of a column; "ipa" is
    # there because the people who write transcriptions call it that.
    "phonetic": "phonetic",
    "phonetics": "phonetic",
    "pronunciation": "phonetic",
    "pronounciation": "phonetic",
    "ipa": "phonetic",
    "pronunciationkey": "phonetic",
}

REQUIRED_COLUMNS = ("word",)

#: Enough for a national word list several times over. The cap exists so an
#: accidental upload of the wrong file fails in a sentence rather than by
#: exhausting the memory of a 512 MiB Cloud Run instance.
MAX_ROWS = 20_000

_NOT_LETTERS = re.compile(r"[^a-z0-9]+")


def _key(header: Any) -> str:
    return _NOT_LETTERS.sub("", str(header or "").strip().lower())


def _clean(value: Any) -> str:
    """Trimmed, with runs of whitespace collapsed.

    openpyxl hands back a float for a cell Excel decided was numeric, so a
    level typed as 2 arrives as 2.0 and `str(2.0)` is "2.0". Integral floats
    are narrowed first, or every numeric column would be rejected.
    """
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, datetime):
        return value.isoformat()
    return " ".join(str(value).split())


def _cell(values: tuple[Any, ...], columns: dict[str, int], name: str) -> str:
    """One named column from a row, or "" when the sheet has no such column.

    Module level rather than a closure in the read loop: a function defined
    inside a loop that reads the loop variable is bound late, and while this
    one happens to be called immediately, the next person to move the call
    would not find that out until an import produced quiet nonsense.
    """
    index = columns.get(name)
    if index is None or index >= len(values):
        return ""
    return _clean(values[index])


class SheetError(Exception):
    """The file is unusable as a whole. Rows have reasons; this has one too."""


#: A scope cell that was blank, or a scope column that was not there at all.
#: A distinct value from None, which means the cell held something no alias
#: matched. `_validate` turns this one into a scope or into an error.
UNSTATED = ""


@dataclass
class ParsedRow:
    """One spreadsheet row, cleaned, with its original line number.

    `number` is the row as Excel shows it -- 1-based and counting the header
    -- because that is the number the person fixing it will be looking at.
    """

    number: int
    word: str
    meaning: str | None
    phonetic: str | None
    level: int | None
    class_number: int | None
    scope: str | None
    error: str | None = None

    @property
    def ok(self) -> bool:
        return self.error is None


@dataclass
class ParsedSheet:
    rows: list[ParsedRow] = field(default_factory=list)
    #: Headers that were present and understood, for the report's benefit.
    columns: dict[str, int] = field(default_factory=dict)

    @property
    def valid(self) -> list[ParsedRow]:
        return [row for row in self.rows if row.ok]


def _validate(row: ParsedRow) -> None:
    """Fills in `error` with the first thing wrong, in the order a human
    would notice it."""
    if not row.word:
        row.error = "No word in this row."
        return
    if len(row.word) > MAX_WORD_LENGTH:
        row.error = f"The word is longer than {MAX_WORD_LENGTH} characters."
        return
    if row.meaning and len(row.meaning) > MAX_MEANING_LENGTH:
        row.error = f"The meaning is longer than {MAX_MEANING_LENGTH} characters."
        return
    if row.phonetic and len(row.phonetic) > MAX_PHONETIC_LENGTH:
        row.error = f"The pronunciation is longer than {MAX_PHONETIC_LENGTH} characters."
        return
    if row.level not in (1, 2):
        row.error = "Level must be 1 or 2."
        return
    if row.class_number is not None and not (MIN_CLASS <= row.class_number <= MAX_CLASS):
        row.error = f"Class must be a whole number between {MIN_CLASS} and {MAX_CLASS}."
        return
    if row.scope == UNSTATED:
        # The level decides it, so a blank cell is only a question at Level
        # 2. Every Level 1 word belongs to the state contest, which is a
        # rule rather than a guess. Level 2 is split between the two
        # contests and nothing in the row says which half this word is in,
        # so the sheet has to say.
        if row.level == 1:
            # A transcription is only used by the national first round, so a
            # Level 1 row carrying one has already said which contest it is
            # for without filling the column in.
            row.scope = Scope.NATIONAL.value if row.phonetic else Scope.STATE.value
        else:
            row.error = "Scope is required for Level 2 words: state or national."
            return
    if row.scope not in {s.value for s in Scope}:
        row.error = "Scope must be national or state."
        return
    if row.level == 1 and row.scope == Scope.NATIONAL.value and not row.phonetic:
        # The same shape of rule as the one below. Nothing is played in that
        # round and the transcription is the question, so a word without one
        # cannot be put to a child at all.
        row.error = "A national Level 1 word needs a pronunciation — it is what the student reads."
        return
    if row.level == 2 and not row.meaning:
        # The same rule the API enforces: Level 2 reveals the meaning after
        # the word plays, so a Level 2 word without one cannot be run.
        row.error = "Level 2 words need a meaning — it is shown to the student."


def _read_level(raw: str) -> int | None:
    try:
        return int(raw)
    except ValueError:
        return None


def _read_class(raw: str) -> int | None:
    """Blank means "no class yet", which is allowed.

    An unparseable value returns a sentinel out of range rather than None,
    so `_validate` reports "Class must be ..." instead of silently importing
    a word whose class the person believed they had set.
    """
    if not raw:
        return None
    try:
        return int(float(raw))
    except ValueError:
        return -1


def _read_scope(raw: str) -> str | None:
    """The cell as written, or `UNSTATED` when there is nothing in it.

    Three outcomes rather than two, because a blank cell and a cell holding
    nonsense deserve different answers: the first is resolved from the
    level, the second is the person's mistake and has to be shown to them.
    `None` is that second case.

    This used to default a blank to 'both', on the grounds that it was the
    widest reading. There is no longer a widest reading -- a word is in the
    state contest or the national one -- so `_validate` decides instead,
    and only Level 2 has a question to answer.

    A sheet exported before the split says 'both' in every row, and now
    fails every row with "Scope must be national or state". That is the
    right outcome rather than a regression: those words have since been
    divided between the contests, and silently re-importing them as
    anything would undo the division.
    """
    if not raw:
        return UNSTATED
    lowered = raw.lower()
    aliases = {
        "national": Scope.NATIONAL.value,
        "nationals": Scope.NATIONAL.value,
        "n": Scope.NATIONAL.value,
        "state": Scope.STATE.value,
        "states": Scope.STATE.value,
        "s": Scope.STATE.value,
    }
    return aliases.get(lowered)


def parse(data: bytes) -> ParsedSheet:
    """Reads the first worksheet into cleaned, validated rows.

    `read_only` and `data_only`: the first streams rather than building the
    whole object graph, and the second gives the *values* of formula cells
    rather than the formula text -- a word list built with CONCAT would
    otherwise import a column of "=A2&B2".
    """
    try:
        book = load_workbook(BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:  # openpyxl raises a zoo of exception types
        raise SheetError(
            "That file could not be read as a spreadsheet. Save it as .xlsx and try again."
        ) from exc

    try:
        sheet = book.worksheets[0]
        rows = sheet.iter_rows(values_only=True)

        try:
            header = next(rows)
        except StopIteration:
            raise SheetError("The spreadsheet is empty.") from None

        columns: dict[str, int] = {}
        for index, cell in enumerate(header):
            name = HEADER_ALIASES.get(_key(cell))
            # First wins: a sheet with two "word" columns uses the leftmost
            # rather than silently preferring whichever came last.
            if name is not None and name not in columns:
                columns[name] = index

        missing = [name for name in REQUIRED_COLUMNS if name not in columns]
        if missing:
            raise SheetError(
                "The first row must name the columns. Expected a 'word' column; "
                f"found: {', '.join(str(c) for c in header if c) or 'nothing'}."
            )

        parsed = ParsedSheet(columns=columns)
        for offset, values in enumerate(rows, start=2):
            if all(value is None or _clean(value) == "" for value in values):
                continue  # a blank spacer row, not an error

            if len(parsed.rows) >= MAX_ROWS:
                raise SheetError(
                    f"That file has more than {MAX_ROWS:,} rows. Split it and import in parts."
                )

            meaning = _cell(values, columns, "meaning")
            phonetic = _cell(values, columns, "phonetic") if "phonetic" in columns else ""
            row = ParsedRow(
                number=offset,
                word=_cell(values, columns, "word"),
                meaning=meaning or None,
                phonetic=phonetic or None,
                # Level is required by validation; an absent column means
                # every row says so, which is the honest outcome.
                level=(
                    _read_level(_cell(values, columns, "level")) if "level" in columns else None
                ),
                # Absent column or empty cell leaves the class unset, which
                # imports fine and simply means the word is not drawn until
                # somebody gives it one.
                class_number=(
                    _read_class(_cell(values, columns, "class_number"))
                    if "class_number" in columns
                    else None
                ),
                scope=_read_scope(_cell(values, columns, "scope")),
            )
            _validate(row)
            parsed.rows.append(row)

        if not parsed.rows:
            raise SheetError("The spreadsheet has a header but no rows.")

        return parsed
    finally:
        book.close()


# ------------------------------------------------------------------ writing

HEADERS = ("word", "meaning", "phonetic", "level", "class_number", "scope")

#: What each column is called on the page, where it differs from the field.
_HEADING = {"class_number": "Class"}

_HEADER_FILL = PatternFill("solid", fgColor="1F2937")
_HEADER_FONT = Font(color="FFFFFF", bold=True)
_WIDTHS = {"word": 24, "meaning": 64, "phonetic": 22, "level": 8, "class_number": 8, "scope": 12}


def _sheet(title: str) -> tuple[Workbook, Any]:
    book = Workbook()
    sheet = book.active
    sheet.title = title
    # "class_number" would be a baffling column heading on a page a teacher
    # fills in. The importer accepts "Class" back, along with Std and Grade.
    sheet.append([_HEADING.get(name, name.capitalize()) for name in HEADERS])

    for index, name in enumerate(HEADERS, start=1):
        cell = sheet.cell(row=1, column=index)
        cell.fill = _HEADER_FILL
        cell.font = _HEADER_FONT
        sheet.column_dimensions[get_column_letter(index)].width = _WIDTHS[name]

    # The header stays visible while somebody scrolls two thousand words.
    sheet.freeze_panes = "A2"
    return book, sheet


def _save(book: Workbook) -> bytes:
    buffer = BytesIO()
    book.save(buffer)
    book.close()
    return buffer.getvalue()


def template() -> bytes:
    """An empty sheet with the headers, and three rows showing the shape.

    The examples are real words rather than "example1", because the things
    they demonstrate cannot be shown by a placeholder:

    * a Level 2 word needs a meaning and a Level 1 word does not;
    * Level 2 names its contest, because Level 2 is split between the two;
    * the national first round is a different round again -- nothing is
      played, so its words carry a pronunciation and need no meaning.

    Three rows rather than two for that last one. Somebody handed a template
    without it would have no way of knowing where to put a transcription,
    and would send the file back with a column of their own invention.
    """
    book, sheet = _sheet("Words")
    sheet.append(["bicycle", "A vehicle with two wheels, pedals and a seat.", "", 1, 3, "state"])
    sheet.append(
        [
            "acquaintance",
            "A person one knows slightly, but who is not a close friend.",
            "",
            2,
            7,
            "national",
        ]
    )
    sheet.append(["abacus", "", "ˈæb.ə.kəs", 1, 3, "national"])

    # The instructions live on their own worksheet, not under the data.
    #
    # Written there after the first version put them in a merged cell below
    # the examples: the reader takes the first worksheet and treats every
    # non-blank row as a word, so the note itself came back as "row 5:
    # Level must be 1 or 2". A template its own importer rejects is the one
    # thing a template must never be.
    notes = book.create_sheet("How to use")
    notes.column_dimensions["A"].width = 100
    for line in (
        "Spell Bee word list — import template",
        "",
        "Fill in the Words sheet. Delete the three example rows before importing.",
        "",
        "word      Required. The spelling the student has to produce.",
        "meaning   Required for Level 2, optional for Level 1.",
        "level     1 or 2. Level 2 shows the meaning after the word plays.",
        "class     The school class, 1 to 12. A word with no class is never",
        "          asked: the examiner picks a class when starting a session",
        "          and only that class's words are drawn.",
        "phonetic  The pronunciation, for national Level 1 only. That round",
        "          shows it instead of playing the word, so those rows need",
        "          one and nothing else does. Leave it blank elsewhere.",
        "scope     national or state. Required for Level 2, which is split",
        "          between the two contests. At Level 1, leave it blank: a",
        "          row with a pronunciation is national, and every other",
        "          Level 1 word is a state word.",
        "",
        "Columns may be in any order, and extra columns are ignored.",
        "Importing the same file twice changes nothing.",
        "A word left out of the file is not removed from the list.",
    ):
        cell = notes.cell(row=notes.max_row + 1, column=1)
        cell.value = line
        cell.alignment = Alignment(wrap_text=False, vertical="top")
    notes["A1"].font = Font(bold=True, size=14)

    return _save(book)


def export(rows: list[Any]) -> bytes:
    """The given words as a spreadsheet, in the order they were handed over.

    Deliberately the same shape the importer reads, so an export can be
    edited and sent straight back. A separate "export format" with a prettier
    layout would be a file nobody can re-import, which for a word list that
    lives in Excel is the whole point lost.
    """
    book, sheet = _sheet("Words")
    for row in rows:
        sheet.append(
            [
                row.word,
                row.meaning or "",
                row.phonetic or "",
                row.level,
                row.class_number,
                row.scope,
            ]
        )
    return _save(book)


def filename(prefix: str) -> str:
    return f"{prefix}-{datetime.now(UTC).strftime('%Y-%m-%d')}.xlsx"


__all__ = [
    "HEADER_ALIASES",
    "MAX_ROWS",
    "ParsedRow",
    "ParsedSheet",
    "SheetError",
    "export",
    "filename",
    "parse",
    "template",
]
