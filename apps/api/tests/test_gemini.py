"""The Gemini scorer (PT-020), with Vertex AI replaced by recorded replies.

Nothing here calls Google. The request the scorer builds is checked for
what matters (the schema pins the paper's criteria, images are shrunk,
temperature 0), and the reply handling is driven with payloads shaped like
Vertex AI's generateContent response.
"""

from __future__ import annotations

import base64
import io
import json
import urllib.error
import uuid
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from PIL import Image
from pydantic import ValidationError

from extraschool_api.models.evaluation import Evaluation, Module
from extraschool_api.routers import evaluate as evaluate_router
from extraschool_api.security.permissions import Role
from extraschool_api.services import gemini, runs
from extraschool_api.services.gemini import GeminiScorer, ScorerUnavailable
from extraschool_api.services.scorer import (
    CriterionAsk,
    PageImage,
    ScoreContext,
    ScorerReplyInvalid,
    check_reply,
)
from extraschool_api.settings import Settings

from .test_evaluate import _entry, _setup, store  # noqa: F401 - store is autouse

CRITERIA = [
    CriterionAsk("tracing", "Proper tracing and joining", 2, ""),
    CriterionAsk("colouring", "Colouring without leaving gaps", 2, "No white patches"),
]
CONTEXT = ScoreContext(
    module="drawing", paper="Classes I-III", class_label="I - A1", theme="My Village"
)


def _jpeg(width: int = 1650, height: int = 2340) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(buffer, format="JPEG")
    return buffer.getvalue()


def _payload(reply: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {
        "candidates": [
            {
                "content": {
                    "role": "model",
                    "parts": [
                        {"text": "thinking...", "thought": True},
                        {"text": json.dumps(reply)},
                    ],
                },
                "finishReason": "STOP",
            }
        ],
        "usageMetadata": {
            "promptTokenCount": 2000,
            "candidatesTokenCount": 300,
            "thoughtsTokenCount": 200,
        },
        "modelVersion": "gemini-test-001",
        **extra,
    }


GOOD = {
    "marks": [
        {"key": "tracing", "mark": 1.5, "reason": "Lines mostly joined."},
        {"key": "colouring", "mark": 2, "reason": "No gaps."},
    ],
    "note": "Neat work.",
    "confidence": 0.8,
    "flags": [],
}


def _scorer(**kw: Any) -> GeminiScorer:
    return GeminiScorer(
        model=kw.pop("model", "gemini-test"),
        project="xtraschool-test",
        location=kw.pop("location", "asia-south1"),
        price_input_per_m=Decimal("1"),
        price_output_per_m=Decimal("4"),
        **kw,
    )


class TestTheRequest:
    def test_pins_the_paper_s_criteria_and_shrinks_the_pages(self) -> None:
        body = gemini.build_request(
            [PageImage(_jpeg(), "image/jpeg")], CRITERIA, CONTEXT, image_px=1024
        )
        config = body["generationConfig"]
        assert config["temperature"] == 0
        assert config["responseMimeType"] == "application/json"
        keys = config["responseSchema"]["properties"]["marks"]["items"]["properties"]["key"]["enum"]
        assert keys == ["tracing", "colouring"]

        text, image = body["contents"][0]["parts"]
        assert "Student's class: I - A1" in text["text"]
        assert "Theme: My Village" in text["text"]
        assert (
            "colouring: Colouring without leaving gaps (out of 2) -- look for: No white patches"
            in text["text"]
        )
        with Image.open(io.BytesIO(base64.b64decode(image["inlineData"]["data"]))) as sent:
            assert max(sent.size) == 1024
        assert "drawing competition" in body["systemInstruction"]["parts"][0]["text"]

    def test_a_re_evaluation_adds_the_strict_instructions(self) -> None:
        strict = ScoreContext(
            module="drawing",
            paper="Classes I-III",
            class_label="I - A1",
            theme="My Village",
            strict=True,
        )
        plain = gemini.build_request(
            [PageImage(_jpeg(), "image/jpeg")], CRITERIA, CONTEXT, image_px=1024
        )["systemInstruction"]["parts"][0]["text"]
        harder = gemini.build_request(
            [PageImage(_jpeg(), "image/jpeg")], CRITERIA, strict, image_px=1024
        )["systemInstruction"]["parts"][0]["text"]
        assert "This is a re-evaluation" not in plain
        assert harder.startswith(plain)
        assert "give the lower one" in harder
        assert "no benefit of the doubt" in harder.lower()
        assert gemini.STRICT_PROMPT_HASH != gemini.PROMPT_HASH

    @pytest.mark.parametrize(
        ("model", "thinking", "expected"),
        [
            # Off by default: thinking is billed as output, the dearest tokens.
            ("gemini-3.5-flash", "off", {"thinkingLevel": "MINIMAL"}),
            ("gemini-3.5-flash", "high", {"thinkingLevel": "HIGH"}),
            ("gemini-2.5-flash", "off", {"thinkingBudget": 0}),
            ("gemini-3.5-flash", "default", None),
        ],
    )
    def test_asks_for_as_little_thinking_as_set(
        self, model: str, thinking: Any, expected: dict[str, Any] | None
    ) -> None:
        body = gemini.build_request(
            [PageImage(_jpeg(), "image/jpeg")],
            CRITERIA,
            CONTEXT,
            image_px=1024,
            model=model,
            thinking=thinking,
        )
        assert body["generationConfig"].get("thinkingConfig") == expected

    def test_asks_again_without_it_if_the_model_refuses_the_thinking_setting(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        scorer = _scorer(model="gemini-3.5-flash")
        monkeypatch.setattr(scorer, "_bearer", lambda: "token")
        sent: list[dict[str, Any]] = []

        def urlopen(request: Any, timeout: float) -> Any:
            body = json.loads(request.data)
            sent.append(body)
            if "thinkingConfig" in body["generationConfig"]:
                raise urllib.error.HTTPError(
                    request.full_url,
                    400,
                    "bad",
                    {},
                    io.BytesIO(b"Unknown name thinkingLevel in thinking_config"),
                )  # type: ignore[arg-type]
            answer = _payload(
                {
                    "marks": [{"key": c.key, "mark": 1, "reason": "Fair."} for c in CRITERIA],
                    "note": "Fair.",
                    "confidence": 0.5,
                    "flags": [],
                }
            )
            return io.BytesIO(json.dumps(answer).encode())

        monkeypatch.setattr(gemini.urllib.request, "urlopen", urlopen)
        reply = scorer.score([PageImage(_jpeg(), "image/jpeg")], CRITERIA, CONTEXT)
        assert len(sent) == 2
        assert reply["_meta"]["thinking"] == "default"

    def test_the_global_region_has_its_own_host(self) -> None:
        assert _scorer().endpoint.startswith(
            "https://asia-south1-aiplatform.googleapis.com/v1/projects/xtraschool-test/locations/asia-south1/"
        )
        assert _scorer(location="global").endpoint.startswith("https://aiplatform.googleapis.com/")


class TestTheReply:
    def test_reads_the_answer_and_counts_what_it_cost(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        scorer = _scorer()
        monkeypatch.setattr(scorer, "_post", lambda body: _payload(GOOD))
        raw = scorer.score([PageImage(_jpeg(), "image/jpeg")], CRITERIA, CONTEXT)
        meta = raw.pop("_meta")
        assert check_reply(raw, CRITERIA).confidence == 0.8
        # 2000 in at $1/M, 500 out (reply + thinking) at $4/M.
        assert Decimal(meta["cost_usd"]) == Decimal("0.004")
        assert meta["model_version"] == "gemini-test-001"
        assert meta["prompt_hash"] == gemini.PROMPT_HASH
        assert meta["strict"] is False

    def test_a_refusal_is_said_plainly(self) -> None:
        with pytest.raises(ScorerReplyInvalid, match="SAFETY"):
            gemini.read_reply({"promptFeedback": {"blockReason": "SAFETY"}})
        with pytest.raises(ScorerReplyInvalid, match="MAX_TOKENS"):
            gemini.read_reply(
                {"candidates": [{"content": {"parts": []}, "finishReason": "MAX_TOKENS"}]}
            )
        with pytest.raises(ScorerReplyInvalid, match="not the JSON"):
            gemini.read_reply({"candidates": [{"content": {"parts": [{"text": "12 out of 20"}]}}]})

    def test_asks_again_when_vertex_is_busy(self, monkeypatch: pytest.MonkeyPatch) -> None:
        scorer = _scorer()
        monkeypatch.setattr(scorer, "_bearer", lambda: "token")
        monkeypatch.setattr(gemini.time, "sleep", lambda _s: None)
        calls: list[int] = []

        class Answer(io.BytesIO):
            def __enter__(self) -> Answer:
                return self

            def __exit__(self, *_: object) -> None:
                return None

        def urlopen(request: Any, timeout: float) -> Answer:
            calls.append(1)
            if len(calls) < 3:
                raise urllib.error.HTTPError(request.full_url, 503, "busy", {}, io.BytesIO(b"busy"))  # type: ignore[arg-type]
            return Answer(json.dumps(_payload(GOOD)).encode())

        monkeypatch.setattr(gemini.urllib.request, "urlopen", urlopen)
        assert scorer._post({})["modelVersion"] == "gemini-test-001"
        assert len(calls) == 3

    def test_gives_up_on_a_refusal_that_will_not_change(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        scorer = _scorer()
        monkeypatch.setattr(scorer, "_bearer", lambda: "token")

        def urlopen(request: Any, timeout: float) -> None:
            raise urllib.error.HTTPError(
                request.full_url, 403, "no", {}, io.BytesIO(b"PERMISSION_DENIED")
            )  # type: ignore[arg-type]

        monkeypatch.setattr(gemini.urllib.request, "urlopen", urlopen)
        with pytest.raises(ScorerUnavailable, match="403: PERMISSION_DENIED"):
            scorer._post({})

    def test_the_quote_estimates_a_page_from_the_prices(self) -> None:
        # 1,950 in at $1/M and 230 out at $4/M.
        assert _scorer().price_per_page == Decimal("0.00287")


class TestSettings:
    def test_gemini_needs_a_model(self, settings: Settings) -> None:
        with pytest.raises(ValidationError, match="GEMINI_MODEL"):
            Settings(**{**settings.model_dump(), "scorer": "gemini", "gemini_model": ""})

    def test_builds_the_gemini_scorer(self, settings: Settings) -> None:
        from extraschool_api.services.scorer import build_scorer

        configured = Settings(
            **{
                **settings.model_dump(),
                "scorer": "gemini",
                "gemini_model": "gemini-test",
                "google_cloud_project": "xtraschool-test",
            }
        )
        built = build_scorer(configured)
        assert isinstance(built, GeminiScorer)
        assert (built.model, built.location) == ("gemini-test", "asia-south1")


class TestARun:
    async def test_marks_with_gemini_and_learns_what_a_page_costs(
        self,
        app: FastAPI,
        client: AsyncClient,
        signed_in_as: Any,
        make_evaluation: Any,
        sync_engine: Any,
        db_session: Any,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        drawing: Evaluation = make_evaluation("Drawing 2026", module=Module.DRAWING)
        await _setup(client, drawing)
        _entry(sync_engine, drawing, "ADW1001", image="img/dhanish")
        _entry(sync_engine, drawing, "ADW1002", image="img/nila")

        scorer = _scorer()
        monkeypatch.setattr(gemini, "_shrink", lambda page, longest: page.data)
        sent: list[uuid.UUID] = []

        def post(body: dict[str, Any]) -> dict[str, Any]:
            sent.append(uuid.uuid4())
            keys = body["generationConfig"]["responseSchema"]["properties"]["marks"]["items"][
                "properties"
            ]["key"]["enum"]
            return _payload(
                {
                    "marks": [{"key": k, "mark": 1, "reason": "Fair."} for k in keys],
                    "note": "Fair work.",
                    "confidence": 0.7,
                    "flags": ["incomplete"],
                }
            )

        monkeypatch.setattr(scorer, "_post", post)
        monkeypatch.setattr(runs, "build_scorer", lambda _settings: scorer)
        app.dependency_overrides[evaluate_router.scorer] = lambda: scorer
        try:
            # Before anything is marked: the estimate from the price sheet.
            found = (await client.get(f"/api/evaluations/{drawing.id}/evaluate")).json()["data"]
            assert Decimal(found["pending"]["cost_usd"]) == Decimal("0.00574")

            response = await client.post(f"/api/evaluations/{drawing.id}/evaluate", json={})
            assert response.status_code == 201, response.text
            run = response.json()["data"]
            assert (run["status"], run["scored"], run["provider"]) == ("done", 2, "gemini")
            # What the replies said they cost, not the estimate.
            assert Decimal(run["cost_usd"]) == Decimal("0.008")
            assert len(sent) == 2

            rows = (
                await client.get(
                    f"/api/evaluations/{drawing.id}/evaluate/entries", params={"state": "scored"}
                )
            ).json()["data"]
            assert {r["flags"][0] for r in rows} == {"incomplete"}
            assert {Decimal(r["total"]) for r in rows} == {Decimal("2")}
            # And from now on a page is quoted at what it really cost.
            assert await runs.page_rate(db_session, scorer) == Decimal("0.004")
            # Marks made with another thinking setting cost differently: not counted.
            thinking = _scorer(thinking="high")
            assert await runs.page_rate(db_session, thinking) == thinking.price_per_page
        finally:
            app.dependency_overrides.pop(evaluate_router.scorer, None)

    async def test_the_quote_uses_what_pages_really_cost(
        self, db_session: Any, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # No marks by this model yet: the estimate.
        scorer = _scorer()
        assert await runs.page_rate(db_session, scorer) == scorer.price_per_page
