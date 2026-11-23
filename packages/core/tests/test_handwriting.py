"""Handwriting accuracy maths (PT-021), with property tests."""

from __future__ import annotations

from decimal import Decimal

import pytest
from hypothesis import given
from hypothesis import strategies as st

from extraschool_core.handwriting import (
    accuracy_mark,
    compare,
    round3,
    total,
    words,
)

PASSAGE = "The village wakes early. Birds sing, and the river shines in the sun."

word = st.text(alphabet="abcdefghij", min_size=1, max_size=6)
text_of_words = st.lists(word, min_size=1, max_size=40).map(" ".join)


def test_case_punctuation_and_spacing_do_not_count() -> None:
    written = "the  Village wakes early\nbirds sing and the river shines in the sun"
    assert compare(PASSAGE, written).ratio == Decimal("1.000")


def test_curly_apostrophes_are_the_same_word() -> None:
    curly = "Don" + chr(0x2019) + "t stop"
    assert words(curly) == words("don't stop") == ["don't", "stop"]


def test_a_missing_word_and_a_misspelt_word() -> None:
    match = compare("one two three four", "one too four")
    assert match.matched == 2
    assert match.ratio == Decimal("0.500")
    kinds = [(op.kind, op.expected, op.written) for op in match.ops]
    assert ("wrong", "two", "too") in kinds
    assert ("missing", "three", None) in kinds


def test_extra_words_lower_the_ratio_too() -> None:
    match = compare("one two", "one two one two")
    assert match.ratio == Decimal("0.500")
    assert [op.kind for op in match.ops].count("extra") == 2


def test_nothing_written_scores_zero_but_is_not_a_wrong_passage() -> None:
    match = compare(PASSAGE, "")
    assert match.ratio == Decimal("0.000")
    assert not match.wrong_passage


def test_a_different_passage_is_flagged() -> None:
    match = compare(PASSAGE, "My best friend lives across the road from my house.")
    assert match.wrong_passage


def test_accuracy_averages_the_passages() -> None:
    full = compare("a b c d", "a b c d")
    half = compare("a b c d", "a b")
    assert accuracy_mark([full, half], 40) == Decimal("30.000")


def test_three_places_half_up() -> None:
    assert round3(Decimal("1.0005")) == Decimal("1.001")
    assert accuracy_mark([compare("a b c", "a")], 10) == Decimal("3.330")
    assert total([Decimal("3.333"), Decimal("1.1115")]) == Decimal("4.445")


def test_an_empty_passage_is_refused() -> None:
    with pytest.raises(ValueError):
        compare("  ...  ", "anything")
    with pytest.raises(ValueError):
        accuracy_mark([], 10)


@given(text_of_words)
def test_copying_the_passage_exactly_is_full_marks(passage: str) -> None:
    assert compare(passage, passage).ratio == Decimal("1.000")
    assert accuracy_mark([compare(passage, passage)], 25) == Decimal("25.000")


@given(text_of_words, st.text(max_size=200))
def test_the_ratio_is_between_zero_and_one(passage: str, written: str) -> None:
    ratio = compare(passage, written).ratio
    assert Decimal(0) <= ratio <= Decimal(1)


@given(text_of_words, st.lists(word, max_size=40).map(" ".join))
def test_the_steps_rebuild_both_texts(passage: str, written: str) -> None:
    match = compare(passage, written)
    assert [op.expected for op in match.ops if op.expected is not None] == words(passage)
    assert [op.written for op in match.ops if op.written is not None] == words(written)
    assert sum(op.kind == "same" for op in match.ops) == match.matched


@given(st.lists(text_of_words, min_size=1, max_size=4), st.integers(min_value=1, max_value=100))
def test_accuracy_never_exceeds_the_maximum(passages: list[str], top: int) -> None:
    matches = [compare(p, p[: len(p) // 2]) for p in passages]
    assert Decimal(0) <= accuracy_mark(matches, top) <= Decimal(top)
