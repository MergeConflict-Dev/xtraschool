"""Global search (PT-034): what it finds, and who it finds it for."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Engine

from extraschool_api.models.evaluation import Evaluation, Module
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

from .test_evaluate import _entry, _run, _setup, store  # noqa: F401 - store is autouse

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]


async def _search(client: AsyncClient, q: str) -> dict[str, Any]:
    response = await client.get("/api/search", params={"q": q})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _names(group: dict[str, Any], key: str = "name") -> list[str]:
    return [row[key] for row in group["rows"]]


@pytest.fixture
async def contests(
    client: AsyncClient,
    signed_in_as: SignIn,
    make_evaluation: MakeEvaluation,
    sync_engine: Engine,
) -> dict[str, Any]:
    """Drawing 2026, partly marked, and Handwriting 2026 with nothing in yet.

    The same four children are on both masters, as they would be for a
    school that entered them for both.
    """
    drawing = make_evaluation("Drawing 2026", module=Module.DRAWING, theme="My Village")
    writing = make_evaluation("Handwriting 2026", module=Module.HANDWRITING)
    await signed_in_as(Role.ORGANISER)
    await _setup(client, drawing)
    await _setup(client, writing)
    entries = {
        "dhanish": _entry(sync_engine, drawing, "ADW1001", image="img/dhanish"),
        "nila": _entry(sync_engine, drawing, "ADW1002", image="img/nila"),
    }
    await _run(client, drawing)
    # Sheets in after the run: received, not marked.
    entries["arun"] = _entry(sync_engine, drawing, "ADW1004", image="img/arun")
    return {"drawing": drawing, "writing": writing, "entries": entries}


class TestFinding:
    async def test_a_child_by_name_in_every_contest_they_are_in(
        self, client: AsyncClient, contests: dict[str, Any]
    ) -> None:
        found = await _search(client, "nila")
        assert [(r["name"], r["contest"]) for r in found["students"]["rows"]] == [
            ("NILA S", "Drawing 2026"),
            ("NILA S", "Handwriting 2026"),
        ]

    async def test_how_far_each_submission_has_got(
        self, client: AsyncClient, contests: dict[str, Any]
    ) -> None:
        drawing = contests["drawing"]
        entries = contests["entries"]
        found = await _search(client, "ADW100")
        progress = {
            (r["reg_no"], r["contest"]): (r["progress"], r["entry_id"])
            for r in found["students"]["rows"]
        }
        assert progress[("ADW1001", "Drawing 2026")] == ("marked", str(entries["dhanish"]))
        assert progress[("ADW1004", "Drawing 2026")] == ("sheets_in", str(entries["arun"]))
        assert progress[("ADW1001", "Handwriting 2026")] == ("no_sheets", None)
        # Six of eight, and it says there are more.
        assert len(found["students"]["rows"]) == 6
        assert found["students"]["more"] is True

        detail = await client.get(
            f"/api/evaluations/{drawing.id}/human-check/entries/{entries['dhanish']}"
        )
        response = await client.post(
            f"/api/evaluations/{drawing.id}/entries/{entries['dhanish']}/accept",
            json={"ai_result_id": detail.json()["data"]["ai_result_id"]},
        )
        assert response.status_code == 200, response.text
        found = await _search(client, "ADW1001")
        assert found["students"]["rows"][0]["progress"] == "checked"

    async def test_a_registration_number_typed_in_full_comes_first(
        self, client: AsyncClient, contests: dict[str, Any]
    ) -> None:
        found = await _search(client, "adw1004")
        assert _names(found["students"], "reg_no") == ["ADW1004", "ADW1004"]
        assert found["students"]["rows"][0]["name"] == "ARUN P"

    async def test_a_contest_by_its_theme(
        self, client: AsyncClient, contests: dict[str, Any]
    ) -> None:
        found = await _search(client, "village")
        assert _names(found["contests"]) == ["Drawing 2026"]
        assert found["contests"]["rows"][0]["theme"] == "My Village"

    async def test_a_school_is_one_row_with_its_count(
        self, client: AsyncClient, contests: dict[str, Any]
    ) -> None:
        found = await _search(client, "school")
        schools = {(r["school"], r["contest"]): r["students"] for r in found["schools"]["rows"]}
        assert schools == {
            ("ACHYUTA PUBLIC SCHOOL", "Drawing 2026"): 4,
            ("ACHYUTA PUBLIC SCHOOL", "Handwriting 2026"): 4,
        }
        # The school's children are behind that row, not listed one by one.
        assert found["students"]["rows"] == []

    async def test_a_word(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await signed_in_as(Role.ORGANISER)
        for word in ("atlas", "atmosphere", "cat"):
            response = await client.post(
                "/api/words", json={"word": word, "level": 1, "scope": "state"}
            )
            assert response.status_code == 201, response.text
        found = await _search(client, "at")
        assert _names(found["words"], "word") == ["atlas", "atmosphere", "cat"]

    @pytest.mark.parametrize("q", ["", " ", "a", "%", "_"])
    async def test_too_little_to_go_on_finds_nothing(
        self, client: AsyncClient, contests: dict[str, Any], q: str
    ) -> None:
        found = await _search(client, q)
        assert all(not found[g]["rows"] for g in ("contests", "students", "schools", "words"))

    async def test_wildcards_are_taken_literally(
        self, client: AsyncClient, contests: dict[str, Any]
    ) -> None:
        found = await _search(client, "%%")
        assert not found["students"]["rows"]
        assert not found["schools"]["rows"]


class TestWhoSeesWhat:
    async def test_a_judge_for_one_contest_finds_only_its_children(
        self, client: AsyncClient, contests: dict[str, Any], signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.EVALUATOR, evaluation_id=contests["drawing"].id)
        found = await _search(client, "nila")
        assert [r["contest"] for r in found["students"]["rows"]] == ["Drawing 2026"]
        found = await _search(client, "2026")
        assert _names(found["contests"]) == ["Drawing 2026"]
        found = await _search(client, "achyuta")
        assert [r["contest"] for r in found["schools"]["rows"]] == ["Drawing 2026"]

    async def test_a_scoped_grant_does_not_read_the_word_list(
        self, client: AsyncClient, contests: dict[str, Any], signed_in_as: SignIn
    ) -> None:
        response = await client.post(
            "/api/words", json={"word": "village", "level": 1, "scope": "state"}
        )
        assert response.status_code == 201, response.text
        await signed_in_as(Role.VIEWER, evaluation_id=contests["drawing"].id)
        found = await _search(client, "village")
        assert _names(found["contests"]) == ["Drawing 2026"]
        assert found["words"]["rows"] == []

    async def test_an_examiner_finds_words_and_no_children(
        self, client: AsyncClient, contests: dict[str, Any], signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.EXAMINER)
        found = await _search(client, "nila")
        assert found["students"]["rows"] == []
        assert found["contests"]["rows"] == []

    async def test_signed_out_is_refused(self, client: AsyncClient) -> None:
        response = await client.get("/api/search", params={"q": "nila"})
        assert response.status_code == 401

    async def test_someone_with_no_grants_finds_nothing(
        self, client: AsyncClient, contests: dict[str, Any], signed_in_as: SignIn
    ) -> None:
        await signed_in_as()
        found = await _search(client, "nila")
        assert all(not found[g]["rows"] for g in ("contests", "students", "schools", "words"))
