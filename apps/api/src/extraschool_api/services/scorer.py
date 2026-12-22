"""The scorer: what looks at a sheet and gives marks (PT-019).

One interface, two kinds behind it:

* **FakeScorer** -- the stand-in, used locally, in tests, and on staging until
  the real model is switched on. Its marks are made up but *repeatable*: the
  same images give the same marks, every time, on every machine, so a test
  can assert on them and a demo does not change between two clicks.
* **GeminiScorer** (services/gemini.py, PT-020) -- Gemini on Vertex AI,
  behind the same interface. Nothing that calls a scorer changed when it
  arrived.

The scorer is given the sheet's pages, the paper's criteria (with the marks
each is out of), and what it needs to know about the paper -- its name, the
contest's theme, the student's class -- and returns a mark and a short
reason for every criterion.

**Every reply is checked before it is used.** A model can return a mark above
the maximum, skip a criterion, or invent one; `check_reply` refuses all of
those rather than letting a bad number into the results.
"""

from __future__ import annotations

import hashlib
import random
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from extraschool_api.settings import Settings


@dataclass(frozen=True)
class PageImage:
    data: bytes
    content_type: str


@dataclass(frozen=True)
class CriterionAsk:
    key: str
    name: str
    max: int
    guide: str


@dataclass(frozen=True)
class ScoreContext:
    module: str
    paper: str
    class_label: str
    theme: str | None
    #: A re-evaluation a person asked for: marked under the strict
    #: instructions, with no benefit of the doubt.
    strict: bool = False


#: What a scorer can say about a sheet besides its marks -- each one sends
#: the sheet to a person in the human check.
Flag = Literal["blank", "off_theme", "incomplete", "poor_scan", "not_original"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MarkReply(_Strict):
    key: str
    mark: float = Field(ge=0)
    reason: str = Field(default="", max_length=500)


class ScoreReply(_Strict):
    marks: list[MarkReply]
    note: str = Field(default="", max_length=1000)
    confidence: float = Field(ge=0, le=1)
    flags: list[Flag] = Field(default_factory=list)


class ScorerReplyInvalid(ValueError):
    """The scorer answered, but not with something that can be used."""


def check_reply(raw: dict[str, Any], criteria: Sequence[CriterionAsk]) -> ScoreReply:
    try:
        reply = ScoreReply.model_validate(raw)
    except ValidationError as exc:
        raise ScorerReplyInvalid(f"The reply does not have the expected shape: {exc}") from exc

    by_key = {c.key: c for c in criteria}
    given = [m.key for m in reply.marks]
    if sorted(given) != sorted(by_key):
        raise ScorerReplyInvalid(
            f"Marks were for {sorted(given)}, but the paper asks for {sorted(by_key)}."
        )
    for mark in reply.marks:
        top = by_key[mark.key].max
        if mark.mark > top:
            raise ScorerReplyInvalid(
                f"“{by_key[mark.key].name}” was given {mark.mark}, above its maximum of {top}."
            )
    return reply


class ScorerProvider(Protocol):
    #: Recorded on every mark: which scorer, and exactly which model.
    name: str
    model: str
    #: What marking one page costs, in US dollars, for the estimate shown
    #: before a run starts and the spend counted while it goes.
    price_per_page: Decimal

    def score(
        self,
        pages: Sequence[PageImage],
        criteria: Sequence[CriterionAsk],
        context: ScoreContext,
    ) -> dict[str, Any]:
        """The raw reply. The caller checks it with `check_reply`."""
        ...


_REASONS = (
    (0.85, "Done well throughout."),
    (0.65, "Mostly done well, with a few places that fall short."),
    (0.0, "Falls short in several places."),
)


class FakeScorer:
    """Made-up marks, the same every time for the same images."""

    name = "fake"
    model = "fake-v1"
    price_per_page = Decimal("0")

    def score(
        self,
        pages: Sequence[PageImage],
        criteria: Sequence[CriterionAsk],
        context: ScoreContext,
    ) -> dict[str, Any]:
        digest = hashlib.sha256(b"".join(page.data for page in pages)).digest()
        rng = random.Random(digest)  # noqa: S311 - stand-in marks, not security

        marks = []
        for criterion in criteria:
            share = 0.4 + 0.6 * rng.random()
            # Half marks: what a person marking out of 2 or 3 actually gives.
            mark = round(criterion.max * share * 2) / 2
            reason = next(text for floor, text in _REASONS if share >= floor)
            marks.append({"key": criterion.key, "mark": mark, "reason": reason})
        return {
            "marks": marks,
            "note": "Stand-in marks: the real AI is not switched on yet."
            + (" Re-evaluated strictly." if context.strict else ""),
            "confidence": 0.5,
            # One sheet in twelve, so the human check has something to show.
            "flags": ["incomplete"] if digest[0] < 22 else [],
        }


def build_scorer(settings: Settings) -> ScorerProvider:
    if settings.scorer == "fake":
        return FakeScorer()
    if settings.scorer == "gemini":
        # Imported here: the stand-in should not need Pillow or Google's auth
        # libraries to load.
        from extraschool_api.services.gemini import GeminiScorer

        return GeminiScorer(  # type: ignore[return-value]
            model=settings.gemini_model,
            project=settings.google_cloud_project,
            location=settings.vertex_location,
            price_input_per_m=settings.gemini_price_input_per_m,
            price_output_per_m=settings.gemini_price_output_per_m,
            image_px=settings.scoring_image_px,
            timeout_s=settings.gemini_timeout_s,
            thinking=settings.gemini_thinking,
        )
    raise ValueError(f"Unknown scorer {settings.scorer!r}.")
