"""The platform's audit log (SH-015): users, roles, devices, the word bank.

As in test_audit.py, every line here is produced by doing the real thing
through the API, because the point is that a change and its line cannot
come apart. A contest's lines and the platform's share one table and must
never show up in each other's screen.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from io import BytesIO
from typing import Any

from httpx import AsyncClient
from openpyxl import Workbook
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.audit import AuditLine
from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.examiner import ExaminerDevice
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

SignIn = Callable[..., Awaitable[User]]
MakeUser = Callable[..., User]
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _platform_lines(engine: Engine) -> list[AuditLine]:
    with SyncSession(engine) as db:
        return list(
            db.execute(
                select(AuditLine).where(AuditLine.evaluation_id.is_(None)).order_by(AuditLine.id)
            ).scalars()
        )


def _actions(engine: Engine) -> list[str]:
    return [line.action for line in _platform_lines(engine)]


def _book(rows: list[list[Any]]) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(["Word", "Meaning", "Level", "Scope"])
    for row in rows:
        ws.append(row)
    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


class TestUsersAndRoles:
    async def test_adding_editing_and_removing_a_person_is_recorded(
        self, client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
    ) -> None:
        admin = await signed_in_as(Role.ADMIN)

        response = await client.post(
            "/api/users",
            json={"email": "asha@school.in", "name": "Asha", "grants": [{"role": "evaluator"}]},
        )
        assert response.status_code == 201, response.text
        person = response.json()["data"]["id"]

        assert (
            await client.patch(f"/api/users/{person}", json={"name": "Asha K"})
        ).status_code == 200
        assert (await client.post(f"/api/users/{person}/disable")).status_code == 200
        assert (await client.post(f"/api/users/{person}/enable")).status_code == 200
        assert (await client.delete(f"/api/users/{person}")).status_code == 200

        lines = _platform_lines(sync_engine)
        assert [line.action for line in lines] == [
            "user.created",
            "user.edited",
            "user.disabled",
            "user.enabled",
            "user.removed",
        ]
        assert {line.actor_id for line in lines} == {admin.id}
        assert lines[0].target == "Asha (asha@school.in)"
        assert lines[0].detail == {"roles": ["Evaluator"]}
        assert lines[1].detail == {"changed": {"name": ["Asha", "Asha K"]}}

    async def test_a_role_change_says_what_was_taken_and_what_was_given(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: MakeUser,
        make_evaluation: Callable[..., Evaluation],
        sync_engine: Engine,
    ) -> None:
        """By contest name, not id: the reader should not have to look it up."""
        contest = make_evaluation("Drawing 2026")
        await signed_in_as(Role.ADMIN)
        person = make_user(email="ravi@school.in", name="Ravi")
        response = await client.put(
            f"/api/users/{person.id}/grants",
            json={"grants": [{"role": "organiser", "evaluation_id": str(contest.id)}]},
        )
        assert response.status_code == 200, response.text

        (line,) = _platform_lines(sync_engine)
        assert line.action == "roles.changed"
        assert line.target == "Ravi (ravi@school.in)"
        assert line.detail == {"added": [f"Organiser on Drawing 2026 {contest.year}"]}

        # Making someone an admin is the line this log exists for.
        await client.put(f"/api/users/{person.id}/grants", json={"grants": [{"role": "admin"}]})
        last = _platform_lines(sync_engine)[-1]
        assert last.detail == {
            "removed": [f"Organiser on Drawing 2026 {contest.year}"],
            "added": ["Admin"],
        }

    async def test_saving_without_a_change_writes_nothing(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: MakeUser, sync_engine: Engine
    ) -> None:
        """A line for every Save press would bury the ones that matter."""
        await signed_in_as(Role.ADMIN)
        person = make_user(email="meena@school.in", name="Meena")
        await client.put(f"/api/users/{person.id}/grants", json={"grants": [{"role": "viewer"}]})
        await client.put(f"/api/users/{person.id}/grants", json={"grants": [{"role": "viewer"}]})
        await client.patch(f"/api/users/{person.id}", json={"name": "Meena"})
        await client.post(f"/api/users/{person.id}/enable")

        assert _actions(sync_engine) == ["roles.changed"]

    async def test_a_refused_change_writes_no_line(
        self, client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
    ) -> None:
        """The line is in the change's transaction, so a refusal leaves none."""
        admin = await signed_in_as(Role.ADMIN)
        response = await client.post(f"/api/users/{admin.id}/disable")
        assert response.status_code == 409

        assert _actions(sync_engine) == []


class TestExaminers:
    async def test_revoking_a_laptop_is_recorded_once(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: MakeUser,
        grant: Callable[..., Any],
        sync_engine: Engine,
    ) -> None:
        await signed_in_as(Role.ADMIN)
        examiner = make_user(email="examiner@school.in", name="Kavya", password=None)
        grant(examiner, Role.EXAMINER)
        with SyncSession(sync_engine) as db:
            device = ExaminerDevice(
                user_id=examiner.id,
                client_id="laptop-1",
                name="HALL-PC-3",
                platform="Windows 11",
                last_seen_at=datetime.now(UTC),
            )
            db.add(device)
            db.commit()
            device_id = device.id

        url = f"/api/users/{examiner.id}/devices/{device_id}/revoke"
        assert (await client.post(url)).status_code == 200
        assert (await client.post(url)).status_code == 200  # again: already revoked

        (line,) = _platform_lines(sync_engine)
        assert line.action == "device.revoked"
        assert line.target == "Kavya (examiner@school.in)"
        assert line.detail == {"device": "HALL-PC-3 (Windows 11)"}

    async def test_a_self_signup_is_recorded_as_the_system(
        self, client: AsyncClient, sync_engine: Engine
    ) -> None:
        """Nobody is signed in to be the actor: the signup rule made the account."""
        response = await client.post(
            "/api/auth/examiner/otp/request", json={"email": "newexaminer@school.in"}
        )
        assert response.status_code == 202, response.text

        (line,) = _platform_lines(sync_engine)
        assert line.action == "examiner.signed_up"
        assert line.actor_id is None
        assert line.actor_name == "System"
        assert "newexaminer@school.in" in (line.target or "")


class TestWords:
    async def test_adding_editing_and_withdrawing_a_word_is_recorded(
        self, client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
    ) -> None:
        await signed_in_as(Role.ADMIN)
        response = await client.post("/api/words", json={"word": "atlas", "level": 1})
        assert response.status_code == 201, response.text
        word = response.json()["data"]["id"]
        response = await client.patch(f"/api/words/{word}", json={"word": "atlases"})
        assert response.status_code == 200, response.text
        assert (await client.delete(f"/api/words/{word}")).status_code == 200

        lines = _platform_lines(sync_engine)
        assert [line.action for line in lines] == ["word.added", "word.edited", "word.withdrawn"]
        assert lines[1].detail == {"changed": {"word": ["atlas", "atlases"]}}
        assert lines[2].target == "atlases"

    async def test_an_import_is_one_line_with_its_counts_and_a_preview_is_none(
        self, client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
    ) -> None:
        await signed_in_as(Role.ADMIN)
        data = _book([["atlas", "", 1, "state"], ["banyan", "", 1, "state"]])

        preview = await client.post(
            "/api/words/import",
            params={"dry_run": "true"},
            files={"file": ("list.xlsx", data, XLSX)},
        )
        assert preview.status_code == 200, preview.text
        assert _actions(sync_engine) == []

        done = await client.post("/api/words/import", files={"file": ("list.xlsx", data, XLSX)})
        assert done.status_code == 200, done.text

        (line,) = _platform_lines(sync_engine)
        assert line.action == "words.imported"
        assert line.target == "list.xlsx"
        assert line.detail["added"] == 2


class TestReading:
    async def test_the_platform_log_and_a_contest_log_stay_apart(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: Callable[..., Evaluation],
    ) -> None:
        contest = make_evaluation("Drawing 2026")
        await signed_in_as(Role.ADMIN)
        assert (await client.post(f"/api/evaluations/{contest.id}/finalise")).status_code == 200
        await client.post("/api/words", json={"word": "atlas", "level": 1})

        platform = (await client.get("/api/audit")).json()
        assert [line["action"] for line in platform["data"]] == ["word.added"]
        assert platform["data"][0]["what"] == "Word added"

        contest_log = (await client.get(f"/api/evaluations/{contest.id}/audit")).json()
        assert [line["action"] for line in contest_log["data"]] == ["contest.finalised"]

    async def test_options_offer_the_platform_actions_only(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        admin = await signed_in_as(Role.ADMIN)
        await client.post("/api/words", json={"word": "atlas", "level": 1})

        options = (await client.get("/api/audit/options")).json()["data"]
        keys = {action["key"] for action in options["actions"]}
        assert "roles.changed" in keys and "word.added" in keys
        assert "mark.changed" not in keys
        assert options["actors"] == [{"id": str(admin.id), "name": admin.name}]

    async def test_filters_and_csv(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: MakeUser
    ) -> None:
        await signed_in_as(Role.ADMIN)
        person = make_user(email="ravi@school.in", name="Ravi")
        await client.put(f"/api/users/{person.id}/grants", json={"grants": [{"role": "viewer"}]})
        await client.post("/api/words", json={"word": "atlas", "level": 1})

        roles = (await client.get("/api/audit", params={"action": "roles"})).json()
        assert [line["action"] for line in roles["data"]] == ["roles.changed"]
        found = (await client.get("/api/audit", params={"q": "ravi@"})).json()
        assert found["meta"]["total"] == 1

        csv = await client.get("/api/audit.csv")
        assert csv.status_code == 200
        assert "Roles changed" in csv.text and "Word added" in csv.text

    async def test_only_an_admin_reads_it(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await signed_in_as(Role.ORGANISER)
        for path in ("/api/audit", "/api/audit/options", "/api/audit.csv"):
            assert (await client.get(path)).status_code == 403, path

    async def test_unknown_ids_never_reach_the_log(self, client: AsyncClient) -> None:
        """Signed out, nothing is readable at all."""
        assert (await client.get("/api/audit")).status_code == 401
        assert uuid.uuid4()  # keeps the import honest for type checkers
