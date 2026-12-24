"""Gemini on Vertex AI: the real scorer (PT-020).

One call per submission: the sheet's pages, the paper's criteria, and a
schema the reply must fit -- a mark and a reason per criterion, a note,
a confidence and any flags. `check_reply` then refuses anything outside the
paper (a mark above the maximum, a criterion missing or invented) before a
mark is kept, exactly as for the stand-in.

**No API key.** The call is made as the service account the API runs as,
through Application Default Credentials -- the same way the word audio is
made (services/word_audio.py) -- so there is nothing to leak or rotate. On a
developer's machine, `gcloud auth application-default login`.

**Pinned and traceable.** Every reply keeps, in ``_meta``: the exact model
version Google reports, a hash of the instructions it was given, the tokens
it used, and what that cost at the configured prices. "Why did it give 12?"
can be answered from the stored reply long after the run.

Temperature 0 and a fixed schema keep the marks as repeatable as a model
allows. Pages are shrunk to `scoring_image_px` on the longest side first:
image tokens grow with size, and a drawing is judged as well at 1024 px.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import time
import urllib.error
import urllib.request
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal, get_args

import structlog
from PIL import Image

from extraschool_api.services.scorer import (
    CriterionAsk,
    Flag,
    PageImage,
    ScoreContext,
    ScorerReplyInvalid,
)

log = structlog.get_logger(__name__)

FLAGS: tuple[str, ...] = get_args(Flag)

INSTRUCTIONS = """\
You mark one student's submission in a children's {kind} competition held \
across schools in India, strictly against the question paper's criteria. You \
are applying a rubric, not giving an impression: the same work must always get \
the same marks.

How to mark:
- Mark each criterion only on what its name and its "look for" note describe. \
Nothing else adds or takes away marks -- not taste, not neatness or effort \
unless a criterion asks for them, not how the work compares with others.
- Give every criterion a mark from 0 up to its maximum, in steps of 0.5. Give \
the maximum when the work fully meets the criterion, 0 when it does not meet \
it at all, and in between in proportion to how much of it is met.
- The paper is set for the student's class; apply its criteria as written for \
that class.
- Base every mark only on what you can see on the sheet. Ignore the printed \
header, the QR code, and any name, school or registration number written on \
it: they must never change a mark.
- For each criterion, give one short sentence saying what on the sheet earned \
or lost the mark.
- "note": one or two sentences on how the work meets the paper as a whole.
- "confidence": how sure you are of these marks, from 0 to 1. Lower it when \
the scan is unclear or a criterion is hard to see in the image.
- "flags": add any that apply, otherwise leave it empty:
  blank (nothing drawn or written), off_theme (does not follow the paper or \
theme), incomplete (clearly unfinished), poor_scan (the image is too unclear \
to judge), not_original (traced, printed or copied).
- A blank sheet gets 0 on every criterion and the blank flag.

Answer only with the JSON the schema asks for."""

#: Added to the instructions for a re-evaluation a person asked for. The
#: model is not shown the first marks: it marks the sheet afresh, to a
#: stricter standard, so the second opinion is its own.
STRICT = """\

This is a re-evaluation. A person asked for this submission to be marked \
again, so mark it afresh and more strictly than a first marking:
- Give no benefit of the doubt. A criterion earns marks only for what is \
clearly and plainly visible on the sheet; what you cannot see clearly does \
not earn the mark.
- When the work sits between two marks, give the lower one. Never round up.
- Give the maximum only when the work meets the criterion fully, with no \
fault you can point to. Any visible shortfall -- a gap, a smudge, a stray or \
uneven line, a part left unfinished -- takes it below the maximum.
- Judge each criterion on its own: strength in one never lifts another.
- Reward nothing a criterion does not ask for: not effort, not ambition, not \
the student's age, not how hard the subject looks.
- Check the flags with care: not_original if any part looks traced, printed \
or copied; incomplete if any part is unfinished; off_theme if it strays from \
the paper or theme.
- Each reason must name the specific thing on the sheet that earned or cost \
the mark.
- Lower your confidence wherever the scan makes a criterion hard to judge.

Answer only with the JSON the schema asks for."""

#: Changes whenever the instructions or the reply's shape change, and is kept
#: with every mark, so marks made under different instructions can be told
#: apart.
PROMPT_HASH = hashlib.sha256((INSTRUCTIONS + "|schema-v1|" + ",".join(FLAGS)).encode()).hexdigest()[
    :16
]
STRICT_PROMPT_HASH = hashlib.sha256(
    (INSTRUCTIONS + STRICT + "|schema-v1|" + ",".join(FLAGS)).encode()
).hexdigest()[:16]


def instructions(kind: str, *, strict: bool = False) -> str:
    """The system instructions: the marking rules, and the strict ones on top."""
    text = INSTRUCTIONS.format(kind=kind)
    return text + STRICT if strict else text


#: A reply that times out or is refused for load is asked again, twice.
RETRY_STATUS = {429, 500, 502, 503, 504}
RETRY_WAITS = (2.0, 6.0)


class ScorerUnavailable(RuntimeError):
    """The model could not be reached, or would not answer."""


def _shrink(page: PageImage, longest: int) -> bytes:
    with Image.open(io.BytesIO(page.data)) as image:
        image = image.convert("RGB")
        image.thumbnail((longest, longest))
        buffer = io.BytesIO()
        image.save(buffer, format="JPEG", quality=85)
        return buffer.getvalue()


def _schema(criteria: Sequence[CriterionAsk]) -> dict[str, Any]:
    return {
        "type": "OBJECT",
        "properties": {
            "marks": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {
                        "key": {"type": "STRING", "enum": [c.key for c in criteria]},
                        "mark": {"type": "NUMBER"},
                        "reason": {"type": "STRING"},
                    },
                    "required": ["key", "mark", "reason"],
                },
            },
            "note": {"type": "STRING"},
            "confidence": {"type": "NUMBER"},
            "flags": {"type": "ARRAY", "items": {"type": "STRING", "enum": list(FLAGS)}},
        },
        "required": ["marks", "note", "confidence", "flags"],
    }


def _paper(criteria: Sequence[CriterionAsk], context: ScoreContext, pages: int) -> str:
    lines = [
        f"Question paper: {context.paper}",
        f"Student's class: {context.class_label}",
    ]
    if context.theme:
        lines.append(f"Theme: {context.theme}")
    lines.append(f"The submission has {pages} sheet{'s' if pages != 1 else ''}, shown below.")
    lines.append("")
    lines.append("Criteria (key, what is marked, maximum):")
    for c in criteria:
        guide = f" -- look for: {c.guide}" if c.guide else ""
        lines.append(f"- {c.key}: {c.name} (out of {c.max}){guide}")
    return "\n".join(lines)


Thinking = Literal["off", "low", "medium", "high", "default"]

#: Gemini 2.5 takes a token budget for its thinking; Gemini 3 takes a level,
#: and cannot switch it off entirely -- "minimal" is its least.
_BUDGETS: dict[str, int] = {"off": 0, "low": 1024, "medium": 8192, "high": 24576}
_LEVELS: dict[str, str] = {"off": "MINIMAL", "low": "LOW", "medium": "MEDIUM", "high": "HIGH"}


def _thinking(model: str, thinking: Thinking) -> dict[str, Any] | None:
    """The `thinkingConfig` for this model, or None to leave it to the model."""
    if thinking == "default":
        return None
    if model.startswith("gemini-2"):
        return {"thinkingBudget": _BUDGETS[thinking]}
    return {"thinkingLevel": _LEVELS[thinking]}


def build_request(
    pages: Sequence[PageImage],
    criteria: Sequence[CriterionAsk],
    context: ScoreContext,
    *,
    image_px: int,
    model: str = "",
    thinking: Thinking = "off",
) -> dict[str, Any]:
    kind = "handwriting" if context.module == "handwriting" else "drawing"
    parts: list[dict[str, Any]] = [{"text": _paper(criteria, context, len(pages))}]
    for page in pages:
        parts.append(
            {
                "inlineData": {
                    "mimeType": "image/jpeg",
                    "data": base64.b64encode(_shrink(page, image_px)).decode(),
                }
            }
        )
    config: dict[str, Any] = {
        "temperature": 0,
        "responseMimeType": "application/json",
        "responseSchema": _schema(criteria),
    }
    thinking_config = _thinking(model, thinking)
    if thinking_config is not None:
        config["thinkingConfig"] = thinking_config
    return {
        "systemInstruction": {"parts": [{"text": instructions(kind, strict=context.strict)}]},
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": config,
    }


def read_reply(payload: dict[str, Any]) -> dict[str, Any]:
    """The JSON the model answered with, or ScorerReplyInvalid saying why not."""
    candidates = payload.get("candidates") or []
    if not candidates:
        blocked = (payload.get("promptFeedback") or {}).get("blockReason")
        raise ScorerReplyInvalid(f"The model gave no answer ({blocked or 'no candidates'}).")
    first = candidates[0]
    text = "".join(
        part.get("text", "")
        for part in (first.get("content") or {}).get("parts", [])
        if not part.get("thought")
    )
    if not text.strip():
        raise ScorerReplyInvalid(
            f"The model gave no answer ({first.get('finishReason', 'empty reply')})."
        )
    try:
        reply = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ScorerReplyInvalid("The model's answer was not the JSON asked for.") from exc
    if not isinstance(reply, dict):
        raise ScorerReplyInvalid("The model's answer was not the JSON asked for.")
    return reply


@dataclass
class GeminiScorer:
    model: str
    project: str
    location: str
    price_input_per_m: Decimal = Decimal("0")
    price_output_per_m: Decimal = Decimal("0")
    image_px: int = 1024
    timeout_s: float = 60.0
    thinking: Thinking = "off"
    name: str = "gemini"
    _credentials: Any = field(default=None, repr=False)

    #: Tokens for one page -- the image at `image_px` plus its share of the
    #: instructions -- and for the reply, as staging measured them with
    #: thinking off (Dec 2026). Only for the quote before a model has marked
    #: anything; after that the quote is the measured cost, and what a sheet
    #: actually cost is always counted from the reply.
    TOKENS_IN_PER_PAGE = 1950
    TOKENS_OUT_PER_PAGE = 230

    @property
    def price_per_page(self) -> Decimal:
        return (
            self.price_input_per_m * self.TOKENS_IN_PER_PAGE
            + self.price_output_per_m * self.TOKENS_OUT_PER_PAGE
        ) / Decimal(1_000_000)

    @property
    def endpoint(self) -> str:
        host = (
            "aiplatform.googleapis.com"
            if self.location == "global"
            else f"{self.location}-aiplatform.googleapis.com"
        )
        return (
            f"https://{host}/v1/projects/{self.project}/locations/{self.location}"
            f"/publishers/google/models/{self.model}:generateContent"
        )

    def _bearer(self) -> str:
        import google.auth
        import google.auth.transport.requests

        if self._credentials is None:
            try:
                self._credentials, _ = google.auth.default(
                    scopes=["https://www.googleapis.com/auth/cloud-platform"]
                )
            except Exception as error:
                raise ScorerUnavailable(
                    "No Google credentials. Run `gcloud auth application-default login`."
                ) from error
        if not self._credentials.valid:
            self._credentials.refresh(google.auth.transport.requests.Request())
        return str(self._credentials.token)

    def _post(self, body: dict[str, Any]) -> dict[str, Any]:
        data = json.dumps(body).encode()
        for attempt in range(len(RETRY_WAITS) + 1):
            request = urllib.request.Request(
                self.endpoint,
                data=data,
                headers={
                    "Authorization": f"Bearer {self._bearer()}",
                    "x-goog-user-project": self.project,
                    "Content-Type": "application/json",
                },
            )
            try:
                with urllib.request.urlopen(request, timeout=self.timeout_s) as answer:
                    payload: dict[str, Any] = json.loads(answer.read())
                    return payload
            except urllib.error.HTTPError as error:
                detail = error.read()[:500].decode(errors="replace")
                config = body.get("generationConfig", {})
                if (
                    error.code == 400
                    and "thinking" in detail.lower()
                    and "thinkingConfig" in config
                ):
                    # The model would not take the thinking setting: ask again
                    # with the model's own, rather than fail every sheet.
                    log.warning("gemini_thinking_refused", model=self.model, detail=detail[:200])
                    config.pop("thinkingConfig")
                    return self._post(body)
                if error.code in RETRY_STATUS and attempt < len(RETRY_WAITS):
                    log.warning("gemini_retry", status=error.code, attempt=attempt + 1)
                    time.sleep(RETRY_WAITS[attempt])
                    continue
                raise ScorerUnavailable(f"Vertex AI answered {error.code}: {detail}") from error
            except (OSError, TimeoutError) as error:
                if attempt < len(RETRY_WAITS):
                    log.warning("gemini_retry", error=repr(error), attempt=attempt + 1)
                    time.sleep(RETRY_WAITS[attempt])
                    continue
                raise ScorerUnavailable("Vertex AI could not be reached.") from error
        raise ScorerUnavailable("Vertex AI could not be reached.")  # pragma: no cover

    def cost(self, usage: dict[str, Any]) -> Decimal:
        prompt = int(usage.get("promptTokenCount") or 0)
        output = int(usage.get("candidatesTokenCount") or 0) + int(
            usage.get("thoughtsTokenCount") or 0
        )
        return (self.price_input_per_m * prompt + self.price_output_per_m * output) / Decimal(
            1_000_000
        )

    def score(
        self,
        pages: Sequence[PageImage],
        criteria: Sequence[CriterionAsk],
        context: ScoreContext,
    ) -> dict[str, Any]:
        body = build_request(
            pages,
            criteria,
            context,
            image_px=self.image_px,
            model=self.model,
            thinking=self.thinking,
        )
        started = time.monotonic()
        payload = self._post(body)
        reply = read_reply(payload)
        usage = payload.get("usageMetadata") or {}
        reply["_meta"] = {
            "model_version": payload.get("modelVersion") or self.model,
            "prompt_hash": STRICT_PROMPT_HASH if context.strict else PROMPT_HASH,
            "strict": context.strict,
            # So the quote is worked out only from marks made the same way;
            # "default" if the model refused the setting.
            "thinking": self.thinking
            if "thinkingConfig" in body["generationConfig"]
            else "default",
            "usage": usage,
            "cost_usd": str(self.cost(usage).quantize(Decimal("0.000001"))),
            "seconds": round(time.monotonic() - started, 2),
        }
        return reply
