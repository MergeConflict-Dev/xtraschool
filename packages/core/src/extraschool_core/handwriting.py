"""Handwriting accuracy: how much of the passage the student wrote (PT-021).

The model reads the page and says what the student wrote. The comparison
with the passage happens here, in plain code, so the accuracy mark is
arithmetic anyone can check by hand rather than a number the model chose.

* **Words, not letters.** Case, punctuation and spacing are ignored: a
  handwriting contest marks whether the passage was copied, and "Village,"
  against "village" is the same word written neatly. A misspelt word is a
  wrong word.
* **The ratio is matched words over the longer of the two.** Leaving words
  out lowers it, and so does adding words the passage does not have -- a
  student who wrote the passage twice has not copied it twice as well.
* **Marks to three decimal places**, rounded half up, in Decimal: a mark
  that differs in the fifteenth place between the API and an export is a
  support call.
"""

from __future__ import annotations

import difflib
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

#: Below this, the student most likely copied a different passage (or the
#: model read the wrong page) -- worth a person's look, not just a low mark.
WRONG_PASSAGE_BELOW = Decimal("0.35")

_THOUSANDTH = Decimal("0.001")
_WORD = re.compile(r"[^\W_]+(?:'[^\W_]+)*")
_APOSTROPHES = str.maketrans(dict.fromkeys(map(chr, (0x2019, 0x2018, 0x02BC, 0x60)), "'"))


def round3(value: Decimal) -> Decimal:
    """Three decimal places, half up -- the one rounding every mark uses."""
    return value.quantize(_THOUSANDTH, rounding=ROUND_HALF_UP)


def words(text: str) -> list[str]:
    """The words of `text`, compared the way a marker would."""
    folded = unicodedata.normalize("NFKC", text).translate(_APOSTROPHES).casefold()
    return _WORD.findall(folded)


OpKind = Literal["same", "missing", "extra", "wrong"]


@dataclass(frozen=True)
class WordOp:
    """One step of the comparison, for the "what the student wrote" view."""

    kind: OpKind
    expected: str | None
    written: str | None


@dataclass(frozen=True)
class PassageMatch:
    matched: int
    expected: int
    written: int
    #: matched / max(expected, written), three places.
    ratio: Decimal
    ops: tuple[WordOp, ...]

    @property
    def wrong_passage(self) -> bool:
        return self.written > 0 and self.ratio < WRONG_PASSAGE_BELOW


def compare(passage: str, written: str) -> PassageMatch:
    """Compare what was written against the passage, word by word."""
    expected_words = words(passage)
    if not expected_words:
        raise ValueError("A passage needs at least one word.")
    written_words = words(written)

    matcher = difflib.SequenceMatcher(a=expected_words, b=written_words, autojunk=False)
    ops: list[WordOp] = []
    matched = 0
    for tag, a0, a1, b0, b1 in matcher.get_opcodes():
        if tag == "equal":
            matched += a1 - a0
            ops.extend(WordOp("same", w, w) for w in expected_words[a0:a1])
            continue
        gone, added = expected_words[a0:a1], written_words[b0:b1]
        pairs = min(len(gone), len(added))
        ops.extend(WordOp("wrong", e, w) for e, w in zip(gone[:pairs], added[:pairs], strict=True))
        ops.extend(WordOp("missing", e, None) for e in gone[pairs:])
        ops.extend(WordOp("extra", None, w) for w in added[pairs:])

    longer = max(len(expected_words), len(written_words))
    ratio = round3(Decimal(matched) / Decimal(longer))
    return PassageMatch(
        matched=matched,
        expected=len(expected_words),
        written=len(written_words),
        ratio=ratio,
        ops=tuple(ops),
    )


def accuracy_mark(matches: Sequence[PassageMatch], max_mark: Decimal | int) -> Decimal:
    """Accuracy out of `max_mark`: each passage's ratio times the maximum,
    averaged across the passages the student was set."""
    if not matches:
        raise ValueError("Accuracy needs at least one passage.")
    top = Decimal(max_mark)
    per_passage = [m.ratio * top for m in matches]
    return round3(sum(per_passage, Decimal(0)) / Decimal(len(per_passage)))


def total(marks: Sequence[Decimal]) -> Decimal:
    return round3(sum(marks, Decimal(0)))


__all__ = [
    "WRONG_PASSAGE_BELOW",
    "PassageMatch",
    "WordOp",
    "accuracy_mark",
    "compare",
    "round3",
    "total",
    "words",
]
