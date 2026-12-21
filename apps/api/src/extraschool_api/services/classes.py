"""Classes as a filter: "Class X" whatever spelling the master used.

The importer stores a student's grade as `read_class` read it -- "X", "10",
"LKG" -- so one class can be stored two ways in one contest ("X" from one
school's sheet, "10" from another's). A filter by class is therefore a
filter by class *number*, and these helpers turn that number into the
handful of stored spellings it covers, and back.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import case

from extraschool_api.services.rubrics import CLASSES, class_key, class_label

_ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"]
#: Every spelling `read_class` stores for a pre-primary class.
_PRE_PRIMARY = {-3: ["Pre-KG", "NURSERY"], -2: ["LKG"], -1: ["UKG"]}


def spellings(key: int) -> list[str]:
    """The stored grades that mean this class: 10 is "X" or "10"."""
    if key in _PRE_PRIMARY:
        return _PRE_PRIMARY[key]
    return [_ROMAN[key], str(key)]


def order(column: Any) -> Any:
    """A SQL expression sorting a grade column in school order, LKG to XII."""
    return case(*[(column.in_(spellings(k)), k) for k in CLASSES], else_=99)


@dataclass(frozen=True)
class ClassCount:
    key: int
    name: str
    students: int
    received: int = 0


def counted(rows: Iterable[tuple[str, int, int]]) -> list[ClassCount]:
    """(grade, students, received) rows merged by class, in school order.

    A grade nothing can read as a class is left out: it cannot be chosen,
    and its students still show under "All classes".
    """
    merged: dict[int, list[int]] = {}
    for grade, students, received in rows:
        key = class_key(grade)
        if key is None:
            continue
        tally = merged.setdefault(key, [0, 0])
        tally[0] += int(students)
        tally[1] += int(received)
    return [
        ClassCount(key=k, name=class_label(k), students=s, received=r)
        for k, (s, r) in sorted(merged.items())
    ]


__all__ = ["ClassCount", "counted", "order", "spellings"]
