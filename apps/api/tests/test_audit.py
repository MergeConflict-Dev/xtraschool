"""The audit log (SH-015) and its screen's API (PT-036).

The lines are produced by doing the real things through the API -- a master
upload, a finalise, a label print -- because the point of the log is that
the change and its line cannot come apart.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from io import BytesIO

import pytest
from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.audit import AuditLine
from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

SCHOOL = "ACHYUTA PUBLIC SCHOOL, DINDIGUL"


def _master() -> bytes:
    book = Workbook()
    sheet = book.active
    sheet.append(["NAME", "CLASS", "SCHOOL", "REG NO", "COORDINATOR", "STATE"])
    sheet.append(["DHANISH A", "I - A1", SCHOOL, "ADW1001", "ARUNA DEVI", "TAMIL NADU"])
    sheet.append(["NILA S", "I - A1", SCHOOL, "ADW1002", "ARUNA DEVI", "TAMIL NADU"])
    buffer = BytesIO()
    book.save(buffer)
    return buffer.getvalue()


async def _contest_with_history(
    client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
) -> tuple[Evaluation, User]:
    """A master upload, a label print, a download and a finalise, by an admin."""
    contest = make_evaluation("Drawing 2026")
    admin = await signed_in_as(Role.ADMIN)
    base = f"/api/evaluations/{contest.id}"
    response = await client.post(
        f"{base}/master",
        files={"file": ("master.xlsx", _master(), "application/octet-stream")},
    )
    assert response.status_code == 200, response.text
    assert (await client.get(f"{base}/labels.pdf", params={"reg_no": "ADW1002"})).status_code == 200
    assert (await client.get(f"{base}/students.csv")).status_code == 200
    assert (await client.post(f"{base}/finalise")).status_code == 200
    return contest, admin


def _lines(engine: Engine, contest_id: uuid.UUID) -> list[AuditLine]:
    with SyncSession(engine) as db:
        return list(
            db.execute(
                select(AuditLine)
                .where(AuditLine.evaluation_id == contest_id)
                .order_by(AuditLine.id)
            ).scalars()
        )


class TestWhatIsRecorded:
    async def test_each_change_writes_a_line_saying_who_and_what(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest, admin = await _contest_with_history(client, signed_in_as, make_evaluation)

        lines = _lines(sync_engine, contest.id)
        assert [line.action for line in lines] == [
            "master.uploaded",
            "labels.printed",
            "export.students",
            "contest.finalised",
        ]
        assert {line.actor_id for line in lines} == {admin.id}
        assert {line.actor_name for line in lines} == {admin.name}
        master, printed = lines[0], lines[1]
        assert master.detail["added"] == 2
        assert printed.target == "ADW1002"
        assert printed.detail == {"students": 1, "copies": 1, "sheets": 1}
        assert all(line.request_id for line in lines)

    async def test_a_refused_change_writes_nothing(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation("Drawing 2026")
        await signed_in_as(Role.VIEWER)
        assert (await client.post(f"/api/evaluations/{contest.id}/finalise")).status_code == 403
        assert _lines(sync_engine, contest.id) == []

    async def test_saying_it_again_changes_nothing_and_writes_nothing(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
    ) -> None:
        contest = make_evaluation("Drawing 2026")
        await signed_in_as(Role.ORGANISER)
        for _ in range(2):
            assert (await client.post(f"/api/evaluations/{contest.id}/finalise")).status_code == 200
        assert [line.action for line in _lines(sync_engine, contest.id)] == ["contest.finalised"]


class TestAppendOnly:
    @pytest.mark.parametrize(
        "statement",
        [
            "UPDATE audit_log SET actor_name = 'Somebody else'",
            "UPDATE audit_log SET detail = '{}'::jsonb",
            "DELETE FROM audit_log",
        ],
    )
    async def test_the_database_refuses_to_change_or_delete_a_line(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        sync_engine: Engine,
        statement: str,
    ) -> None:
        contest, _ = await _contest_with_history(client, signed_in_as, make_evaluation)
        with pytest.raises(DBAPIError, match="append-only"), sync_engine.begin() as conn:
            conn.execute(text(statement))
        assert len(_lines(sync_engine, contest.id)) == 4


class TestReading:
    async def test_newest_first_with_the_action_in_words(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
    ) -> None:
        contest, admin = await _contest_with_history(client, signed_in_as, make_evaluation)

        response = await client.get(f"/api/evaluations/{contest.id}/audit", params={"page_size": 2})
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["meta"]["total"] == 4
        assert body["meta"]["has_more"] is True
        first = body["data"][0]
        assert first["action"] == "contest.finalised"
        assert first["what"] == "Contest finalised"
        assert first["actor_name"] == admin.name

    async def test_filters_by_who_what_when_and_words(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
    ) -> None:
        contest, admin = await _contest_with_history(client, signed_in_as, make_evaluation)
        url = f"/api/evaluations/{contest.id}/audit"

        async def actions(**params: str) -> list[str]:
            response = await client.get(url, params=params)
            assert response.status_code == 200, response.text
            return [line["action"] for line in response.json()["data"]]

        assert await actions(action="export") == ["export.students"]
        assert await actions(action="labels.printed") == ["labels.printed"]
        assert len(await actions(actor=str(admin.id))) == 4
        assert await actions(actor=str(uuid.uuid4())) == []
        assert await actions(q="adw1002") == ["labels.printed"]
        assert await actions(**{"to": "2000-01-01"}) == []
        assert len(await actions(**{"from": "2000-01-01"})) == 4

        options = (await client.get(f"{url}/options")).json()["data"]
        assert options["actors"] == [{"id": str(admin.id), "name": admin.name}]
        assert {"key": "mark.changed", "label": "Mark changed"} in options["actions"]

    async def test_the_csv_carries_the_filters_and_is_safe_in_a_spreadsheet(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
    ) -> None:
        contest, admin = await _contest_with_history(client, signed_in_as, make_evaluation)
        response = await client.get(
            f"/api/evaluations/{contest.id}/audit.csv", params={"action": "contest"}
        )
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/csv")
        rows = response.content.decode("utf-8-sig").strip().splitlines()
        assert rows[0].startswith("When (UTC),Who,What")
        assert len(rows) == 2
        assert "Contest finalised" in rows[1]
        assert admin.name in rows[1]

    @pytest.mark.parametrize("role", [Role.ORGANISER, Role.EVALUATOR, Role.VIEWER])
    async def test_only_an_admin_reads_the_log(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        role: Role,
    ) -> None:
        contest = make_evaluation("Drawing 2026")
        await signed_in_as(role)
        base = f"/api/evaluations/{contest.id}"
        for path in ("/audit", "/audit/options", "/audit.csv"):
            assert (await client.get(base + path)).status_code == 403
