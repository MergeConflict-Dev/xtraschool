"""Results (PT-026): ranked final marks, paper by paper, and the Excel file."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from decimal import Decimal
from io import BytesIO
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook
from sqlalchemy import Engine, update
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, Module
from extraschool_api.models.rubric import AiResult
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services.results import _safe, _sheet_title

from .test_evaluate import PAPER, _entry, _run, _setup, store  # noqa: F401 - store is autouse

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]


@pytest.fixture
def drawing(make_evaluation: MakeEvaluation) -> Evaluation:
    return make_evaluation("Drawing 2026", module=Module.DRAWING)


@pytest.fixture
async def marked(
    client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, sync_engine: Engine
) -> dict[str, uuid.UUID]:
    """Two Class I sheets and one Class II, marked; Class VII sits no paper."""
    await signed_in_as(Role.ORGANISER)
    await _setup(client, drawing)
    ids = {
        "dhanish": _entry(sync_engine, drawing, "ADW1001", image="img/dhanish"),
        "nila": _entry(sync_engine, drawing, "ADW1002", image="img/nila"),
        "arun": _entry(sync_engine, drawing, "ADW1004", image="img/arun"),
    }
    await _run(client, drawing)
    _entry(sync_engine, drawing, "ADW1003", image="img/riya")
    return ids


def _set_totals(engine: Engine, totals: dict[uuid.UUID, str]) -> None:
    with SyncSession(engine) as db:
        for entry_id, value in totals.items():
            db.execute(
                update(AiResult).where(AiResult.entry_id == entry_id).values(total=Decimal(value))
            )
        db.commit()


async def _results(client: AsyncClient, contest: Evaluation, **params: Any) -> dict[str, Any]:
    response = await client.get(f"/api/evaluations/{contest.id}/results", params=params)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _ranks(found: dict[str, Any]) -> dict[str, int]:
    return {row["student"]: row["rank"] for row in found["rows"]}


class TestResults:
    async def test_ranks_each_class_on_the_paper(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        _set_totals(
            sync_engine, {marked["dhanish"]: "3", marked["nila"]: "3.5", marked["arun"]: "1"}
        )
        found = await _results(client, drawing)
        assert found["paper"]["name"] == PAPER["name"]
        assert found["paper"]["classes"] == ["Class I", "Class II", "Class III"]
        assert [c["max"] for c in found["columns"]] == [2, 2]
        assert found["out_of"] == 4
        assert _ranks(found) == {"NILA S": 1, "DHANISH A": 2, "ARUN P": 1}
        # Grouped by class, best first within each.
        assert [r["student"] for r in found["rows"]] == ["NILA S", "DHANISH A", "ARUN P"]
        assert {r["rank_in"] for r in found["rows"]} == {"Class I", "Class II"}
        assert all(r["status"] == "ai_only" for r in found["rows"])

    async def test_ties_share_a_rank(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        _set_totals(sync_engine, {marked["dhanish"]: "3", marked["nila"]: "3", marked["arun"]: "2"})
        found = await _results(client, drawing, rank_by="overall")
        assert _ranks(found) == {"NILA S": 1, "DHANISH A": 1, "ARUN P": 3}
        assert found["rows"][0]["rank_in"] == "the paper"

    async def test_a_person_s_marks_are_the_final_ones(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        _set_totals(sync_engine, {marked["dhanish"]: "3", marked["nila"]: "1", marked["arun"]: "1"})
        review = (
            await client.get(f"/api/evaluations/{drawing.id}/human-check/entries/{marked['nila']}")
        ).json()["data"]
        keys = [c["key"] for c in review["criteria"]]
        response = await client.post(
            f"/api/evaluations/{drawing.id}/entries/{marked['nila']}/marks",
            json={
                "ai_result_id": review["ai_result_id"],
                "marks": {keys[0]: "2", keys[1]: "2"},
                "reason": "Clean edges throughout.",
            },
        )
        assert response.status_code == 200, response.text

        found = await _results(client, drawing)
        nila = next(r for r in found["rows"] if r["student"] == "NILA S")
        assert (nila["rank"], Decimal(nila["total"]), nila["status"]) == (
            1,
            Decimal("4"),
            "changed",
        )
        assert {k: Decimal(v) for k, v in nila["marks"].items()} == {
            keys[0]: Decimal("2"),
            keys[1]: Decimal("2"),
        }
        assert found["changed"] == 1

    async def test_counts_what_is_not_marked_and_what_is_flagged(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
    ) -> None:
        review = (
            await client.get(f"/api/evaluations/{drawing.id}/human-check/entries/{marked['arun']}")
        ).json()["data"]
        await client.post(
            f"/api/evaluations/{drawing.id}/entries/{marked['arun']}/flag",
            json={"ai_result_id": review["ai_result_id"], "note": "Looks traced."},
        )
        found = await _results(client, drawing)
        assert (found["flagged"], found["not_marked"], found["total"]) == (1, 0, 3)

        # Changing the paper leaves every sheet to re-mark: none is final.
        paper = (await client.get(f"/api/evaluations/{drawing.id}/rubrics")).json()["data"][
            "papers"
        ][0]
        changed = {**PAPER, "criteria": [*PAPER["criteria"], {"name": "Neatness", "max": 1}]}  # type: ignore[list-item]
        await client.put(f"/api/evaluations/{drawing.id}/rubrics/{paper['id']}", json=changed)
        found = await _results(client, drawing)
        assert (found["total"], found["not_marked"], found["out_of"]) == (0, 3, 5)

    async def test_narrows_to_a_class_without_ranking_again(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        _set_totals(
            sync_engine, {marked["dhanish"]: "3", marked["nila"]: "3.5", marked["arun"]: "1"}
        )
        found = await _results(client, drawing, rank_by="overall", **{"class": 2})
        # Arun is third on the paper; the filter shows him, it does not re-rank.
        assert _ranks(found) == {"ARUN P": 3}
        assert found["total"] == 1
        # The paper's classes that have students: nobody here is in Class III.
        assert found["classes"] == [
            {"key": 1, "label": "Class I"},
            {"key": 2, "label": "Class II"},
        ]
        assert _ranks(await _results(client, drawing, **{"class": 3})) == {}

    async def test_sorts_by_any_column_either_way(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        _set_totals(
            sync_engine, {marked["dhanish"]: "3", marked["nila"]: "3.5", marked["arun"]: "1"}
        )

        async def order(**params: Any) -> list[str]:
            return [r["student"] for r in (await _results(client, drawing, **params))["rows"]]

        assert await order(sort="total", dir="desc") == ["NILA S", "DHANISH A", "ARUN P"]
        assert await order(sort="total", dir="asc") == ["ARUN P", "DHANISH A", "NILA S"]
        assert await order(sort="student") == ["ARUN P", "DHANISH A", "NILA S"]
        assert await order(sort="student", dir="desc") == ["NILA S", "DHANISH A", "ARUN P"]
        assert (await order(sort="class", dir="desc"))[0] == "ARUN P"

        found = await _results(client, drawing)
        key = found["columns"][0]["key"]
        rows = (await _results(client, drawing, sort=f"mark:{key}", dir="desc"))["rows"]
        marks = [Decimal(r["marks"][key]) for r in rows]
        assert marks == sorted(marks, reverse=True)

        for bad in ("mark:nope", "colour"):
            response = await client.get(
                f"/api/evaluations/{drawing.id}/results", params={"sort": bad}
            )
            assert response.status_code == 422, bad

    async def test_search_and_an_unknown_paper(
        self, client: AsyncClient, drawing: Evaluation, marked: Any
    ) -> None:
        found = await _results(client, drawing, q="nila")
        assert [r["student"] for r in found["rows"]] == ["NILA S"]
        response = await client.get(
            f"/api/evaluations/{drawing.id}/results", params={"paper": str(uuid.uuid4())}
        )
        assert response.status_code == 404

    async def test_a_contest_with_no_papers_is_empty(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        bare = make_evaluation("Bare", module=Module.DRAWING)
        found = await _results(client, bare)
        assert (found["paper"], found["rows"], found["papers"]) == (None, [], [])


class TestExcel:
    async def test_a_sheet_per_paper_with_the_final_marks(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        _set_totals(
            sync_engine, {marked["dhanish"]: "3", marked["nila"]: "3.5", marked["arun"]: "1"}
        )
        response = await client.get(f"/api/evaluations/{drawing.id}/results.xlsx")
        assert response.status_code == 200, response.text
        assert "attachment" in response.headers["content-disposition"]
        book = load_workbook(BytesIO(response.content))
        assert book.sheetnames == ["Classes I-III"]
        rows = list(book["Classes I-III"].iter_rows(values_only=True))
        assert rows[0][:3] == ("Rank in class", "REG NO", "Name")
        assert rows[0][-4:] == ("Total", "Out of", "AI total", "Status")
        assert [(r[0], r[2], r[-4]) for r in rows[1:]] == [
            (1, "NILA S", 3.5),
            (2, "DHANISH A", 3),
            (1, "ARUN P", 1),
        ]

    async def test_a_viewer_reads_results_but_does_not_download_them(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, marked: Any
    ) -> None:
        await signed_in_as(Role.VIEWER)
        assert (await client.get(f"/api/evaluations/{drawing.id}/results")).status_code == 200
        assert (await client.get(f"/api/evaluations/{drawing.id}/results.xlsx")).status_code == 403


def test_cells_are_never_formulas() -> None:
    assert _safe("=HYPERLINK(1)") == "'=HYPERLINK(1)"
    assert _safe("-1") == "'-1"
    assert _safe("NILA") == "NILA"
    assert _safe(3) == 3


def test_sheet_titles_are_legal_and_unique() -> None:
    taken: set[str] = set()
    assert _sheet_title("Classes I/III: crayons", taken) == "Classes I III  crayons"
    long = "A" * 40
    assert _sheet_title(long, taken) == "A" * 31
    assert _sheet_title(long, taken) == "A" * 27 + " (2)"
