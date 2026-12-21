"""Class numbers and the spellings a master's grade column is stored in."""

from __future__ import annotations

from extraschool_api.services import classes
from extraschool_api.services.rubrics import CLASSES, class_key


def test_every_spelling_reads_back_as_its_class() -> None:
    for key in CLASSES:
        spellings = classes.spellings(key)
        assert spellings, key
        assert {class_key(s) for s in spellings} == {key}


def test_roman_and_digits_are_the_same_class() -> None:
    assert set(classes.spellings(10)) == {"X", "10"}
    assert "LKG" in classes.spellings(-2)


def test_counts_merge_spellings_and_skip_what_does_not_read() -> None:
    counted = classes.counted([("X", 3, 1), ("10", 2, 2), ("LKG", 4, 0), ("??", 9, 9)])
    assert [(c.key, c.name, c.students, c.received) for c in counted] == [
        (-2, "LKG", 4, 0),
        (10, "Class X", 5, 3),
    ]
