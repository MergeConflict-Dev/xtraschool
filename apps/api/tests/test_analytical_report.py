"""The Analytical report's student PDF, and the coordinator filter everywhere."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Engine, update
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.student import Student
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import entries

from .test_evaluate import _accept, _entry, store  # noqa: F401 - store is autouse
from .test_report import _pdf_text
from .test_results import _set_totals, drawing, marked  # noqa: F401 - fixtures

SignIn = Callable[..., Awaitable[User]]


@pytest.fixture
def coordinated(sync_engine: Engine, drawing: Evaluation, marked: dict[str, uuid.UUID]) -> Any:  # noqa: F811
    """Dhanish is Ravi Kumar's, Nila is Meena's; Arun and Riya have nobody."""
    with SyncSession(sync_engine) as db:
        for reg_no, name in (("ADW1001", "RAVI KUMAR"), ("ADW1002", "MEENA")):
            db.execute(
                update(Student)
                .where(Student.evaluation_id == drawing.id, Student.reg_no == reg_no)
                .values(coordinator=name)
            )
        db.commit()
    return marked


def _names(rows: list[dict[str, Any]], key: str = "student") -> list[str]:
    return sorted(row[key] for row in rows)


class TestTheStudentPdf:
    async def test_one_student_s_marks_criterion_by_criterion(
        self,
        client: AsyncClient,
        drawing: Evaluation,  # noqa: F811
        marked: dict[str, uuid.UUID],  # noqa: F811
        sync_engine: Engine,
    ) -> None:
        _set_totals(
            sync_engine, {marked["dhanish"]: "3", marked["nila"]: "3.5", marked["arun"]: "1"}
        )
        response = await client.get(f"/api/evaluations/{drawing.id}/results/{marked['nila']}/pdf")
        assert response.status_code == 200, response.text
        assert response.headers["content-type"] == "application/pdf"
        assert "ADW1002%20NILA%20S%20result.pdf" in response.headers["content-disposition"]
        text = _pdf_text(response.content)
        for words in (
            "NILA S",
            "Drawing 2026 · Classes I-III",
            "ADW1002",
            "ACHYUTA PUBLIC SCHOOL",
            "Proper tracing and joining",
            "Colouring without leaving gaps",
            "3.5 / 4",
            "87.5%",
            "1 in Class I",
            "analytical report",
        ):
            assert words in text, words

    async def test_ranks_as_asked(
        self,
        client: AsyncClient,
        drawing: Evaluation,  # noqa: F811
        marked: dict[str, uuid.UUID],  # noqa: F811
        sync_engine: Engine,
    ) -> None:
        _set_totals(
            sync_engine, {marked["dhanish"]: "3", marked["nila"]: "3.5", marked["arun"]: "1"}
        )
        response = await client.get(
            f"/api/evaluations/{drawing.id}/results/{marked['arun']}/pdf",
            params={"rank_by": "overall"},
        )
        assert "3 across the paper" in _pdf_text(response.content)

    async def test_refuses_a_sheet_not_marked_yet_or_unknown(
        self,
        client: AsyncClient,
        drawing: Evaluation,  # noqa: F811
        marked: dict[str, uuid.UUID],  # noqa: F811
        sync_engine: Engine,
    ) -> None:
        riya = _entry(sync_engine, drawing, "ADW1003", image="img/riya2")
        response = await client.get(f"/api/evaluations/{drawing.id}/results/{riya}/pdf")
        # Riya is in Class VII, which no paper covers.
        assert response.status_code == 409
        assert "No question paper" in response.json()["detail"]
        missing = await client.get(f"/api/evaluations/{drawing.id}/results/{uuid.uuid4()}/pdf")
        assert missing.status_code == 404

    async def test_a_viewer_may_not_download_it(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,  # noqa: F811
        marked: dict[str, uuid.UUID],  # noqa: F811
    ) -> None:
        await signed_in_as(Role.VIEWER)
        response = await client.get(f"/api/evaluations/{drawing.id}/results/{marked['nila']}/pdf")
        assert response.status_code == 403


class TestTheCoordinatorFilter:
    async def test_the_options_name_every_coordinator_and_nobody(
        self,
        client: AsyncClient,
        drawing: Evaluation,  # noqa: F811
        coordinated: Any,
    ) -> None:
        found = await client.get(f"/api/evaluations/{drawing.id}/evaluate/options")
        assert found.json()["data"]["coordinators"] == ["MEENA", "RAVI KUMAR", ""]
        report = await client.get(f"/api/evaluations/{drawing.id}/report")
        assert report.json()["data"]["options"]["coordinators"] == ["MEENA", "RAVI KUMAR", ""]

    async def test_evaluate(
        self,
        client: AsyncClient,
        drawing: Evaluation,  # noqa: F811
        coordinated: Any,
    ) -> None:
        url = f"/api/evaluations/{drawing.id}/evaluate/entries"
        one = await client.get(url, params={"coordinator": "MEENA"})
        assert _names(one.json()["data"]) == ["NILA S"]
        none = await client.get(url, params={"coordinator": ""})
        assert _names(none.json()["data"]) == ["ARUN P", "RIYA K"]

    async def test_results_and_the_merged_report(
        self,
        client: AsyncClient,
        drawing: Evaluation,  # noqa: F811
        coordinated: Any,
    ) -> None:
        results = await client.get(
            f"/api/evaluations/{drawing.id}/results", params={"coordinator": "RAVI KUMAR"}
        )
        assert _names(results.json()["data"]["rows"]) == ["DHANISH A"]
        report = await client.get(
            f"/api/evaluations/{drawing.id}/report", params={"coordinator": ""}
        )
        assert _names(report.json()["data"]["rows"]) == ["ARUN P"]

    async def test_human_check(
        self,
        client: AsyncClient,
        drawing: Evaluation,  # noqa: F811
        coordinated: Any,
    ) -> None:
        queue = await client.get(
            f"/api/evaluations/{drawing.id}/human-check/queue",
            params={"show": "all", "coordinator": "MEENA"},
        )
        assert queue.status_code == 200, queue.text
        assert _names(queue.json()["data"]) == ["NILA S"]

    async def test_entries(
        self,
        client: AsyncClient,
        drawing: Evaluation,  # noqa: F811
        coordinated: Any,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        # The tiles' thumbnails are signed; these tests sign nothing.
        async def unsigned(_store: Any, keys: list[str]) -> list[str]:
            return list(keys)

        monkeypatch.setattr(entries, "sign", unsigned)
        url = f"/api/evaluations/{drawing.id}/entries"
        one = await client.get(url, params={"coordinator": "RAVI KUMAR"})
        assert _names(one.json()["data"], "name") == ["DHANISH A"]
        none = await client.get(url, params={"coordinator": ""})
        assert _names(none.json()["data"], "name") == ["ARUN P", "RIYA K"]


async def test_evaluate_says_what_human_check_decided(
    client: AsyncClient,
    drawing: Evaluation,  # noqa: F811
    marked: dict[str, uuid.UUID],  # noqa: F811
) -> None:
    await _accept(client, drawing, marked["nila"])
    found = await client.get(f"/api/evaluations/{drawing.id}/evaluate/entries")
    rows = {row["student"]: row for row in found.json()["data"]}
    assert (rows["NILA S"]["checked"], rows["NILA S"]["decision"]) == (True, "accepted")
    assert (rows["DHANISH A"]["checked"], rows["DHANISH A"]["decision"]) == (False, None)
