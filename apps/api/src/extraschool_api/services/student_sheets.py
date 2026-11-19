"""Reading the client's student master (PT-006).

The master arrives as the client keeps it: one workbook, a sheet per module
(HW for handwriting, DD for drawing), headed NAME, CLASS, SCHOOL, REG NO,
COORDINATOR MOBILE, COORDINATOR, STATE, with blank spacer columns between.
The reader is built around that file and forgiving about what does not
change meaning, in the same way as the word list import (word_sheets.py):

* **Headers are matched loosely** and may sit below a title row. "REG NO",
  "Reg. No." and "Registration Number" are one column.
* **Any sheet can be chosen**, and when none is, the one whose name matches
  the contest's module is used -- DD for drawing, HW for handwriting.
* **CLASS is read into a grade and a section.** "I - A1" is grade I,
  section A1; "LKG A1" is LKG, A1. The grade decides where the class sorts.
* **The coordinator's mobile is cleaned to ten digits.** Excel stores it as
  a number, so it arrives as 7538816556 or 7538816556.0; "+91 75388 16556"
  is the same number. Anything else is dropped with a warning rather than
  stored wrong.

Nothing here touches the database.
"""

from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass, field
from io import BytesIO
from typing import Any

from openpyxl import load_workbook

from extraschool_api.models.evaluation import Module
from extraschool_api.models.student import (
    MAX_CLASS_LABEL,
    MAX_COORDINATOR,
    MAX_NAME,
    MAX_REG_NO,
    MAX_SCHOOL,
    MAX_STATE,
)
from extraschool_api.services.word_sheets import SheetError, _clean, _key

HEADER_ALIASES: dict[str, str] = {
    "name": "name",
    "studentname": "name",
    "student": "name",
    "nameofthestudent": "name",
    "candidatename": "name",
    "class": "class_label",
    "std": "class_label",
    "standard": "class_label",
    "grade": "class_label",
    "classsection": "class_label",
    "classandsection": "class_label",
    "school": "school",
    "schoolname": "school",
    "nameoftheschool": "school",
    "regno": "reg_no",
    "registerno": "reg_no",
    "registrationno": "reg_no",
    "registrationnumber": "reg_no",
    "registernumber": "reg_no",
    "regnumber": "reg_no",
    "rollno": "reg_no",
    "coordinatormobile": "coordinator_mobile",
    "coordinatormobileno": "coordinator_mobile",
    "coordinatormobilenumber": "coordinator_mobile",
    "coordinatorphone": "coordinator_mobile",
    "coordinatorcontact": "coordinator_mobile",
    "coordinator": "coordinator",
    "coordinatorname": "coordinator",
    "state": "state",
    "statename": "state",
}

REQUIRED_COLUMNS = ("name", "class_label", "school", "reg_no", "state")

_HEADINGS = {
    "name": "NAME",
    "class_label": "CLASS",
    "school": "SCHOOL",
    "reg_no": "REG NO",
    "state": "STATE",
}

#: A national contest is tens of thousands of children; the cap is there so
#: the wrong file fails in a sentence rather than by exhausting the memory of
#: a 512 MiB Cloud Run instance.
MAX_ROWS = 60_000

#: How far down a title or a logo row may push the header.
HEADER_SEARCH_ROWS = 10

_LIMITS = {
    "name": MAX_NAME,
    "class_label": MAX_CLASS_LABEL,
    "school": MAX_SCHOOL,
    "reg_no": MAX_REG_NO,
    "state": MAX_STATE,
    "coordinator": MAX_COORDINATOR,
}

# ------------------------------------------------------------------ classes

_ROMAN = {
    "I": 1,
    "II": 2,
    "III": 3,
    "IV": 4,
    "V": 5,
    "VI": 6,
    "VII": 7,
    "VIII": 8,
    "IX": 9,
    "X": 10,
    "XI": 11,
    "XII": 12,
}
_PRE_PRIMARY = {"PREKG": -3, "NURSERY": -3, "PKG": -3, "LKG": -2, "UKG": -1}

# Grade first, then an optional section after a space or a dash. The
# separator is required: without it "XIII" reads as grade XII, section I,
# when it is not a class at all. The roman alternation is longest-first so
# "VIII" is not read as "V" + "III".
_CLASS = re.compile(
    r"""^(?:CLASS\s*|STD\.?\s*|GRADE\s*)?
        (?P<grade>PRE[\s-]?KG|NURSERY|PKG|LKG|UKG|XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I|1[0-2]|[1-9])
        (?:\s*(?:ST|ND|RD|TH|STD)\b)?
        (?:(?:\s*[-\u2013\u2014/.]\s*|\s+)
           (?P<section>[A-Z][A-Z0-9]{0,3}|[0-9]{1,2}))?
        \s*$""",
    re.IGNORECASE | re.VERBOSE,
)


@dataclass(frozen=True)
class ClassParts:
    grade: str
    section: str | None
    #: Where the class sorts among its siblings.
    sort_key: int

    @property
    def folder_name(self) -> str:
        """ "Class I" for a numbered grade; "LKG" stands on its own."""
        return self.grade if self.sort_key < 0 else f"Class {self.grade}"


def read_class(raw: str) -> ClassParts | None:
    """ "I - A1" → (I, A1). None when the value is not a class at all."""
    match = _CLASS.match(raw.strip())
    if match is None:
        return None
    grade = match["grade"].upper()
    compact = re.sub(r"[\s-]", "", grade)
    if compact in _PRE_PRIMARY:
        sort_key = _PRE_PRIMARY[compact]
        grade = {"PREKG": "Pre-KG", "PKG": "Pre-KG"}.get(compact, compact)
    elif grade in _ROMAN:
        sort_key = _ROMAN[grade]
    else:
        sort_key = int(grade)
    section = match["section"].upper() if match["section"] else None
    return ClassParts(grade=grade, section=section, sort_key=sort_key)


# ------------------------------------------------------------------- mobile

_NOT_DIGITS = re.compile(r"\D+")


def read_mobile(value: Any) -> tuple[str | None, str | None]:
    """(ten digits, None) or (None, the reason it was dropped).

    A blank cell is (None, None): a coordinator's number is useful on a
    label run, not required for one.
    """
    if value is None or (isinstance(value, str) and not value.strip()):
        return None, None
    if isinstance(value, float):
        if not value.is_integer():
            return None, "The coordinator mobile is not a phone number."
        value = int(value)
    text = str(value).strip()
    if re.fullmatch(r"\d(\.\d+)?E\+\d+", text, re.IGNORECASE):
        # Stored as text in scientific notation, which means Excel has
        # already thrown the last digits away. Nothing can recover them.
        return None, "The coordinator mobile was saved as 7.5E+09, which loses digits."
    digits = _NOT_DIGITS.sub("", text)
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) != 10:
        return None, "The coordinator mobile is not a ten-digit number."
    return digits, None


# -------------------------------------------------------------------- rows


@dataclass
class ParsedStudent:
    """One row, cleaned. `number` is the row as Excel shows it."""

    number: int
    reg_no: str
    name: str
    class_label: str
    school: str
    state: str
    coordinator: str | None
    coordinator_mobile: str | None
    klass: ClassParts | None = None
    error: str | None = None
    warning: str | None = None

    @property
    def ok(self) -> bool:
        return self.error is None


@dataclass
class ParsedMaster:
    sheet: str
    sheets: list[str]
    rows: list[ParsedStudent] = field(default_factory=list)

    @property
    def valid(self) -> list[ParsedStudent]:
        return [row for row in self.rows if row.ok]


def _validate(row: ParsedStudent) -> None:
    for name, heading in _HEADINGS.items():
        if not getattr(row, name):
            row.error = f"No {heading} in this row."
            return
    for name, limit in _LIMITS.items():
        value = getattr(row, name)
        if value and len(value) > limit:
            row.error = f"{_HEADINGS.get(name, name.upper())} is longer than {limit} characters."
            return
    row.klass = read_class(row.class_label)
    if row.klass is None:
        row.error = (
            f"CLASS '{row.class_label}' is not a class this can read. "
            "Expected something like 'I - A1', 'LKG A1' or '10 B'."
        )


_MODULE_SHEET_HINTS: dict[str, tuple[str, ...]] = {
    Module.DRAWING.value: ("dd", "draw"),
    Module.HANDWRITING.value: ("hw", "hand", "writ"),
}


def choose_sheet(names: list[str], module: str, wanted: str | None) -> str:
    """The sheet asked for, or the one whose name matches the module.

    Matching by name is a default, not a decision: the preview names the
    sheet it used and offers the others, and nothing is written until the
    person has seen which one it was.
    """
    if wanted is not None:
        for name in names:
            if name.strip().lower() == wanted.strip().lower():
                return name
        raise SheetError(f"There is no sheet called {wanted}. The file has: {', '.join(names)}.")
    if len(names) == 1:
        return names[0]
    hints = _MODULE_SHEET_HINTS.get(module, ())
    for name in names:
        key = _key(name)
        if key in hints or any(len(hint) > 2 and hint in key for hint in hints):
            return name
    return names[0]


def _find_header(rows: list[tuple[Any, ...]]) -> tuple[int, dict[str, int]] | None:
    for index, values in enumerate(rows[:HEADER_SEARCH_ROWS]):
        columns: dict[str, int] = {}
        for position, cell in enumerate(values):
            name = HEADER_ALIASES.get(_key(cell))
            if name is not None and name not in columns:
                columns[name] = position
        if "name" in columns and "reg_no" in columns:
            return index, columns
    return None


def _value(values: tuple[Any, ...], columns: dict[str, int], name: str) -> Any:
    index = columns.get(name)
    if index is None or index >= len(values):
        return None
    return values[index]


def _read_rows(data: bytes) -> dict[str, list[tuple[Any, ...]]]:
    """Every sheet's rows, keyed by sheet name. A CSV is one sheet."""
    if data[:2] == b"PK":
        try:
            book = load_workbook(BytesIO(data), read_only=True, data_only=True)
        except Exception as exc:  # openpyxl raises a zoo of exception types
            raise SheetError(
                "That file could not be read as a spreadsheet. Save it as .xlsx and try again."
            ) from exc
        try:
            sheets: dict[str, list[tuple[Any, ...]]] = {}
            for sheet in book.worksheets:
                rows: list[tuple[Any, ...]] = []
                for values in sheet.iter_rows(values_only=True):
                    rows.append(values)
                    if len(rows) > MAX_ROWS + HEADER_SEARCH_ROWS:
                        raise SheetError(
                            f"The sheet {sheet.title} has more than {MAX_ROWS:,} rows. "
                            "Split it and upload in parts."
                        )
                sheets[sheet.title] = rows
            return sheets
        finally:
            book.close()

    for encoding in ("utf-8-sig", "cp1252"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:  # pragma: no cover -- cp1252 decodes nearly anything
        raise SheetError("That file is neither a spreadsheet nor readable text.")
    if "\x00" in text:
        raise SheetError(
            "That file could not be read as a spreadsheet. Save it as .xlsx and try again."
        )
    return {"CSV": [tuple(row) for row in csv.reader(io.StringIO(text))]}


def parse(data: bytes, *, module: str, sheet: str | None = None) -> ParsedMaster:
    """Read one sheet of a master into cleaned, validated rows."""
    sheets = _read_rows(data)
    if not sheets:
        raise SheetError("The spreadsheet is empty.")
    chosen = choose_sheet(list(sheets), module, sheet)
    rows = sheets[chosen]

    found = _find_header(rows)
    if found is None:
        raise SheetError(
            f"Sheet {chosen} has no header row naming NAME and REG NO in its first "
            f"{HEADER_SEARCH_ROWS} rows."
        )
    header_index, columns = found
    missing = [_HEADINGS[name] for name in REQUIRED_COLUMNS if name not in columns]
    if missing:
        raise SheetError(f"Sheet {chosen} has no {', '.join(missing)} column.")

    parsed = ParsedMaster(sheet=chosen, sheets=list(sheets))
    for offset, values in enumerate(rows[header_index + 1 :], start=header_index + 2):
        if all(value is None or _clean(value) == "" for value in values):
            continue  # a blank spacer row, not an error
        mobile, mobile_problem = read_mobile(_value(values, columns, "coordinator_mobile"))
        row = ParsedStudent(
            number=offset,
            reg_no=_clean(_value(values, columns, "reg_no")).upper(),
            name=_clean(_value(values, columns, "name")),
            class_label=_clean(_value(values, columns, "class_label")),
            school=_clean(_value(values, columns, "school")),
            state=_clean(_value(values, columns, "state")),
            coordinator=_clean(_value(values, columns, "coordinator")) or None,
            coordinator_mobile=mobile,
            warning=mobile_problem,
        )
        _validate(row)
        parsed.rows.append(row)

    if not parsed.rows:
        raise SheetError(f"Sheet {chosen} has a header but no students.")
    return parsed


__all__ = [
    "MAX_ROWS",
    "ClassParts",
    "ParsedMaster",
    "ParsedStudent",
    "SheetError",
    "choose_sheet",
    "parse",
    "read_class",
    "read_mobile",
]
