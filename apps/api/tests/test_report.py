"""The merged report (PT-031): one leaderboard across papers, by percentage."""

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

from .test_evaluate import _entry, _run, _setup, store  # noqa: F401 - store is autouse

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

SENIOR = {
    "name": "Classes VII-VIII",
    "classes": [7, 8],
    "criteria": [{"name": "Shading", "max": 5}, {"name": "Colour", "max": 5}],
}


@pytest.fixture
def drawing(make_evaluation: MakeEvaluation) -> Evaluation:
    return make_evaluation("Drawing 2026", module=Module.DRAWING)


@pytest.fixture
async def marked(
    client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, sync_engine: Engine
) -> dict[str, uuid.UUID]:
    """Class I x2 and Class II on a paper out of 4; Class VII on one out of 10."""
    await signed_in_as(Role.ORGANISER)
    await _setup(client, drawing)
    response = await client.post(f"/api/evaluations/{drawing.id}/rubrics", json=SENIOR)
    assert response.status_code == 201, response.text
    ids = {
        "dhanish": _entry(sync_engine, drawing, "ADW1001", image="img/dhanish"),
        "nila": _entry(sync_engine, drawing, "ADW1002", image="img/nila"),
        "riya": _entry(sync_engine, drawing, "ADW1003", image="img/riya"),
        "arun": _entry(sync_engine, drawing, "ADW1004", image="img/arun"),
    }
    await _run(client, drawing)
    # 75%, 50%, 60%, 100%; no AI flags unless a test adds them.
    _ai(sync_engine, {ids["dhanish"]: "3", ids["nila"]: "2", ids["riya"]: "6", ids["arun"]: "4"})
    return ids


def _ai(engine: Engine, totals: dict[uuid.UUID, str], flags: list[str] | None = None) -> None:
    with SyncSession(engine) as db:
        for entry_id, value in totals.items():
            values: dict[str, Any] = {"total": Decimal(value)}
            values["flags"] = flags or []
            db.execute(update(AiResult).where(AiResult.entry_id == entry_id).values(**values))
        db.commit()


async def _report(client: AsyncClient, contest: Evaluation, **params: Any) -> dict[str, Any]:
    response = await client.get(f"/api/evaluations/{contest.id}/report", params=params)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _who(found: dict[str, Any]) -> list[str]:
    return [row["student"] for row in found["rows"]]


class TestTheReport:
    async def test_compares_papers_by_percentage(
        self, client: AsyncClient, drawing: Evaluation, marked: Any
    ) -> None:
        found = await _report(client, drawing)
        assert _who(found) == ["ARUN P", "DHANISH A", "RIYA K", "NILA S"]
        riya = found["rows"][2]
        assert (riya["paper"], riya["out_of"], Decimal(riya["pct"])) == (
            "Classes VII-VIII",
            10,
            Decimal("60.00"),
        )
        kpis = found["kpis"]
        assert kpis["students"] == 4
        assert Decimal(kpis["highest_pct"]) == Decimal("100.00")
        assert Decimal(kpis["average_pct"]) == Decimal("71.25")
        assert kpis["checked_by_person"] == 0
        assert found["options"]["classes"] == [
            {"key": 1, "label": "Class I"},
            {"key": 2, "label": "Class II"},
            {"key": 7, "label": "Class VII"},
        ]

    async def test_filters_narrow_the_figures_too(
        self, client: AsyncClient, drawing: Evaluation, marked: Any
    ) -> None:
        found = await _report(client, drawing, **{"class": 1})
        assert _who(found) == ["DHANISH A", "NILA S"]
        assert found["kpis"]["students"] == 2
        assert found["showing"] == "Class: Class I"
        assert _who(await _report(client, drawing, q="riya")) == ["RIYA K"]

    async def test_top_n_keeps_a_tie_at_the_cut_off(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        found = await _report(client, drawing, top_n=1, top_scope="class")
        assert sorted(_who(found)) == ["ARUN P", "DHANISH A", "RIYA K"]
        assert found["tied_groups"] == 0

        _ai(sync_engine, {marked["nila"]: "3"})  # level with Dhanish
        found = await _report(client, drawing, top_n=1, top_scope="class")
        assert sorted(_who(found)) == ["ARUN P", "DHANISH A", "NILA S", "RIYA K"]
        assert found["tied_groups"] == 1
        assert found["showing"] == "Top 1 per class"
        overall = await _report(client, drawing, top_n=2, top_scope="overall")
        assert _who(overall) == ["ARUN P", "DHANISH A", "NILA S"]

    async def test_shows_who_checked_and_what_changed(
        self, client: AsyncClient, drawing: Evaluation, marked: dict[str, uuid.UUID]
    ) -> None:
        review = (
            await client.get(f"/api/evaluations/{drawing.id}/human-check/entries/{marked['nila']}")
        ).json()["data"]
        keys = [c["key"] for c in review["criteria"]]
        response = await client.post(
            f"/api/evaluations/{drawing.id}/entries/{marked['nila']}/marks",
            json={
                "ai_result_id": review["ai_result_id"],
                "marks": {keys[0]: "2", keys[1]: "1.5"},
                "reason": "Better than the AI saw.",
            },
        )
        assert response.status_code == 200, response.text
        found = await _report(client, drawing)
        nila = next(r for r in found["rows"] if r["student"] == "NILA S")
        assert (nila["status"], Decimal(nila["total"]), Decimal(nila["change"])) == (
            "changed",
            Decimal("3.5"),
            Decimal("1.5"),
        )
        assert nila["checked_by"]
        assert found["kpis"]["checked_by_person"] == 1
        assert _who(await _report(client, drawing, status="changed")) == ["NILA S"]

    async def test_filters_by_an_ai_flag(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        _ai(sync_engine, {marked["riya"]: "6"}, flags=["incomplete"])
        assert _who(await _report(client, drawing, flag="incomplete")) == ["RIYA K"]
        assert _who(await _report(client, drawing, flag="any")) == ["RIYA K"]
        assert _who(await _report(client, drawing, flag="blank")) == []
        assert (await _report(client, drawing))["options"]["flags"] == ["incomplete"]


class TestTheExport:
    async def test_carries_the_filters(
        self, client: AsyncClient, drawing: Evaluation, marked: Any
    ) -> None:
        response = await client.get(
            f"/api/evaluations/{drawing.id}/report.xlsx", params={"class": 1}
        )
        assert response.status_code == 200, response.text
        rows = list(
            load_workbook(BytesIO(response.content))["Merged report"].iter_rows(values_only=True)
        )
        assert rows[1][0] == "Class: Class I"
        assert rows[3][:3] == ("Rank", "REG NO", "Name")
        assert [r[2] for r in rows[4:]] == ["DHANISH A", "NILA S"]

    async def test_a_viewer_reads_but_does_not_download(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, marked: Any
    ) -> None:
        await signed_in_as(Role.VIEWER)
        assert (await client.get(f"/api/evaluations/{drawing.id}/report")).status_code == 200
        assert (await client.get(f"/api/evaluations/{drawing.id}/report.xlsx")).status_code == 403
