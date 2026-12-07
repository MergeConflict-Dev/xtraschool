"""The human check (PT-024).

Sheets are marked through the real Evaluate endpoint with the stand-in
scorer, whose marks are repeatable but not chosen by the test -- so where a
test depends on who ranks first, it reads the AI's marks back and works the
answer out rather than assuming it.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import Engine, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.review import MarkReview
from extraschool_api.models.rubric import AiResult
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

from .test_evaluate import PAPER, _entry, _run, _setup, store  # noqa: F401 - store is autouse

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

NOBODY = {"top_n": 0, "top_scope": "class", "include_flagged": False, "sample_pct": 0}
EVERYBODY = {**NOBODY, "sample_pct": 100}


@pytest.fixture
def drawing(make_evaluation: MakeEvaluation) -> Evaluation:
    return make_evaluation("Drawing 2026", module=Module.DRAWING)


@pytest.fixture
async def marked(
    client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, sync_engine: Engine
) -> dict[str, uuid.UUID]:
    """Two Class I sheets and one Class II, marked; one Class VII that sits no paper."""
    await signed_in_as(Role.ORGANISER)
    await _setup(client, drawing)
    ids = {
        "dhanish": _entry(sync_engine, drawing, "ADW1001", image="img/dhanish"),
        "nila": _entry(sync_engine, drawing, "ADW1002", image="img/nila"),
        "arun": _entry(sync_engine, drawing, "ADW1004", image="img/arun"),
    }
    await _run(client, drawing)
    ids["riya"] = _entry(sync_engine, drawing, "ADW1003", image="img/riya")
    return ids


def _url(contest: Evaluation, path: str) -> str:
    return f"/api/evaluations/{contest.id}/{path}"


async def _rule(client: AsyncClient, contest: Evaluation, rule: dict[str, Any]) -> None:
    response = await client.put(_url(contest, "human-check/rule"), json=rule)
    assert response.status_code == 200, response.text


async def _summary(client: AsyncClient, contest: Evaluation) -> dict[str, Any]:
    response = await client.get(_url(contest, "human-check"))
    assert response.status_code == 200, response.text
    return response.json()["data"]["summary"]


async def _queue(client: AsyncClient, contest: Evaluation, **params: Any) -> list[dict[str, Any]]:
    response = await client.get(_url(contest, "human-check/queue"), params=params)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _detail(client: AsyncClient, contest: Evaluation, entry_id: uuid.UUID) -> dict[str, Any]:
    response = await client.get(_url(contest, f"human-check/entries/{entry_id}"))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _totals(db: AsyncSession) -> dict[uuid.UUID, Decimal]:
    rows = await db.execute(select(AiResult.entry_id, AiResult.total))
    return {row.entry_id: row.total for row in rows.all()}


class TestTheRule:
    async def test_the_default_checks_the_top_ten_flagged_and_a_sample(
        self, client: AsyncClient, drawing: Evaluation, marked: Any
    ) -> None:
        response = await client.get(_url(drawing, "human-check"))
        data = response.json()["data"]
        assert data["rule"] == {
            "top_n": 10,
            "top_scope": "class",
            "include_flagged": True,
            "sample_pct": 5,
        }
        # Three marked; the fourth is not marked, so it is not in the check yet.
        assert data["summary"]["marked"] == 3
        assert data["summary"]["not_marked"] == 0  # Class VII sits no paper: not waiting
        assert data["summary"]["in_check"] == 3

    async def test_top_n_per_class_shares_a_rank_on_a_tie(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        db_session: AsyncSession,
    ) -> None:
        await _rule(client, drawing, {**NOBODY, "top_n": 1})
        totals = await _totals(db_session)
        best_in_one = max(totals[marked["dhanish"]], totals[marked["nila"]])
        # Arun is alone in Class II; in Class I the higher, or both on a tie.
        tops = {marked["arun"]}
        tops |= {marked[w] for w in ("dhanish", "nila") if totals[marked[w]] == best_in_one}

        cards = await _queue(client, drawing, show="all")
        assert {uuid.UUID(c["entry_id"]) for c in cards} == tops
        assert all(c["why"] == ["top"] and c["rank"] == 1 for c in cards)
        assert {c["rank_in"] for c in cards} == {"Class I", "Class II"}

    async def test_top_n_overall(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        db_session: AsyncSession,
    ) -> None:
        await _rule(client, drawing, {**NOBODY, "top_n": 1, "top_scope": "overall"})
        totals = await _totals(db_session)
        # Both papers are out of 4, so the share orders as the total does.
        best = max(totals[marked[w]] for w in ("dhanish", "nila", "arun"))
        cards = await _queue(client, drawing, show="all")
        assert {Decimal(c["ai_total"]) for c in cards} == {best}
        assert cards[0]["rank_in"] == "the contest"

    async def test_only_an_organiser_sets_it(
        self, client: AsyncClient, signed_in_as: SignIn, drawing: Evaluation, marked: Any
    ) -> None:
        await signed_in_as(Role.EVALUATOR)
        response = await client.put(_url(drawing, "human-check/rule"), json=NOBODY)
        assert response.status_code == 403

    async def test_refuses_a_sample_over_a_hundred(
        self, client: AsyncClient, drawing: Evaluation, marked: Any
    ) -> None:
        response = await client.put(
            _url(drawing, "human-check/rule"), json={**NOBODY, "sample_pct": 101}
        )
        assert response.status_code == 422


class TestDecisions:
    async def test_accepting_the_ai_marks_checks_it(
        self, client: AsyncClient, drawing: Evaluation, marked: dict[str, uuid.UUID]
    ) -> None:
        await _rule(client, drawing, EVERYBODY)
        found = await _detail(client, drawing, marked["dhanish"])
        assert found["card"]["status"] == "to_check"
        assert [c["max"] for c in found["criteria"]] == [2, 2]
        assert found["confidence"] == 0.5

        response = await client.post(
            _url(drawing, f"entries/{marked['dhanish']}/accept"),
            json={"ai_result_id": found["ai_result_id"]},
        )
        assert response.status_code == 200, response.text
        after = response.json()["data"]
        assert after["card"]["status"] == "checked"
        assert after["history"][0]["action"] == "accepted"
        assert after["history"][0]["by"]
        summary = await _summary(client, drawing)
        assert (summary["to_check"], summary["checked"]) == (2, 1)

    async def test_changing_the_marks_needs_a_reason(
        self, client: AsyncClient, drawing: Evaluation, marked: dict[str, uuid.UUID]
    ) -> None:
        await _rule(client, drawing, EVERYBODY)
        found = await _detail(client, drawing, marked["nila"])
        keys = [c["key"] for c in found["criteria"]]
        url = _url(drawing, f"entries/{marked['nila']}/marks")
        mine = {keys[0]: "0.5", keys[1]: "2"}
        if [Decimal(found["criteria"][i]["ai_mark"]) for i in (0, 1)] == [
            Decimal("0.5"),
            Decimal("2"),
        ]:
            mine = {keys[0]: "1", keys[1]: "2"}
        body = {"ai_result_id": found["ai_result_id"], "marks": mine}

        response = await client.post(url, json=body)
        assert response.status_code == 422
        assert "why" in response.json()["detail"]

        response = await client.post(url, json={**body, "reason": "Gaps in the colouring."})
        assert response.status_code == 200, response.text
        after = response.json()["data"]
        assert after["card"]["status"] == "checked"
        assert Decimal(after["card"]["final_total"]) == sum(Decimal(v) for v in mine.values())
        assert Decimal(after["card"]["ai_total"]) == Decimal(found["card"]["ai_total"])
        assert [Decimal(c["final_mark"]) for c in after["criteria"]] == [
            Decimal(v) for v in mine.values()
        ]
        assert after["reason"] == "Gaps in the colouring."
        assert after["history"][0]["action"] == "changed"

    async def test_the_same_marks_as_the_ai_is_accepting_them(
        self, client: AsyncClient, drawing: Evaluation, marked: dict[str, uuid.UUID]
    ) -> None:
        await _rule(client, drawing, EVERYBODY)
        found = await _detail(client, drawing, marked["arun"])
        same = {c["key"]: c["ai_mark"] for c in found["criteria"]}
        response = await client.post(
            _url(drawing, f"entries/{marked['arun']}/marks"),
            json={"ai_result_id": found["ai_result_id"], "marks": same},
        )
        assert response.status_code == 200, response.text
        assert response.json()["data"]["history"][0]["action"] == "accepted"

    async def test_refuses_a_mark_above_the_maximum_or_a_missing_one(
        self, client: AsyncClient, drawing: Evaluation, marked: dict[str, uuid.UUID]
    ) -> None:
        found = await _detail(client, drawing, marked["arun"])
        keys = [c["key"] for c in found["criteria"]]
        url = _url(drawing, f"entries/{marked['arun']}/marks")
        base = {"ai_result_id": found["ai_result_id"], "reason": "x"}
        over = await client.post(url, json={**base, "marks": {keys[0]: "3", keys[1]: "1"}})
        assert over.status_code == 422
        assert "out of 2" in over.json()["detail"]
        short = await client.post(url, json={**base, "marks": {keys[0]: "1"}})
        assert short.status_code == 422

    async def test_flagging_needs_a_note_and_keeps_it_out_of_accept_all(
        self, client: AsyncClient, drawing: Evaluation, marked: dict[str, uuid.UUID]
    ) -> None:
        await _rule(client, drawing, EVERYBODY)
        found = await _detail(client, drawing, marked["dhanish"])
        url = _url(drawing, f"entries/{marked['dhanish']}/flag")
        body = {"ai_result_id": found["ai_result_id"], "note": "  "}
        assert (await client.post(url, json=body)).status_code == 422
        response = await client.post(url, json={**body, "note": "Looks traced."})
        assert response.status_code == 200, response.text
        assert response.json()["data"]["card"]["status"] == "flagged"
        assert [c["student"] for c in await _queue(client, drawing, show="flagged")] == [
            "DHANISH A"
        ]

        summary = await _summary(client, drawing)
        response = await client.post(_url(drawing, "human-check/accept-all"))
        assert response.json()["data"]["count"] == summary["acceptable"]
        after = await _summary(client, drawing)
        assert after["flagged"] == 1
        assert after["acceptable"] == 0

    async def test_accept_all_is_one_decision_in_the_history(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: Any,
        db_session: AsyncSession,
        sync_engine: Engine,
    ) -> None:
        await _rule(client, drawing, EVERYBODY)
        # The stand-in flags some sheets; take the flags off so all are acceptable.
        with SyncSession(sync_engine) as db:
            db.execute(update(AiResult).values(flags=[]))
            db.commit()
        response = await client.post(_url(drawing, "human-check/accept-all"))
        assert response.json()["data"]["count"] == 3
        bulks = set((await db_session.scalars(select(MarkReview.bulk_id))).all())
        assert len(bulks) == 1 and None not in bulks
        assert (await _summary(client, drawing))["checked"] == 3

    async def test_confirm_marks_everything_outside_the_check(
        self, client: AsyncClient, drawing: Evaluation, marked: Any
    ) -> None:
        await _rule(client, drawing, NOBODY)
        summary = await _summary(client, drawing)
        assert (summary["in_check"], summary["outside"]) == (0, 3)
        response = await client.post(_url(drawing, "bulk-confirm"))
        assert response.json()["data"]["count"] == 3
        summary = await _summary(client, drawing)
        assert (summary["outside"], summary["confirmed"]) == (0, 3)
        # Pressing it again finds nothing left.
        again = await client.post(_url(drawing, "bulk-confirm"))
        assert again.json()["data"]["count"] == 0


class TestMarkedAgain:
    async def test_a_new_paper_version_needs_checking_again(
        self, client: AsyncClient, drawing: Evaluation, marked: dict[str, uuid.UUID]
    ) -> None:
        await _rule(client, drawing, EVERYBODY)
        old = await _detail(client, drawing, marked["arun"])
        await client.post(
            _url(drawing, f"entries/{marked['arun']}/accept"),
            json={"ai_result_id": old["ai_result_id"]},
        )
        paper = (await client.get(_url(drawing, "rubrics"))).json()["data"]["papers"][0]
        changed = {**PAPER, "criteria": [*PAPER["criteria"], {"name": "Neatness", "max": 1}]}  # type: ignore[list-item]
        await client.put(_url(drawing, f"rubrics/{paper['id']}"), json=changed)

        # Marked on the old version only: not in the check until re-marked.
        response = await client.get(_url(drawing, f"human-check/entries/{marked['arun']}"))
        assert response.status_code == 409
        await _run(client, drawing, kind="stale")

        new = await _detail(client, drawing, marked["arun"])
        assert new["card"]["status"] == "to_check"
        assert len(new["criteria"]) == 3
        # The decision on the old marks is still in the history.
        assert [(h["action"], h["version"]) for h in new["history"]] == [("accepted", 1)]
        # And a decision sent about the old marks is refused.
        stale = await client.post(
            _url(drawing, f"entries/{marked['arun']}/accept"),
            json={"ai_result_id": old["ai_result_id"]},
        )
        assert stale.status_code == 409
        assert "marked again" in stale.json()["detail"]


class TestWhoMay:
    async def test_a_viewer_can_look_but_not_decide(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
    ) -> None:
        await signed_in_as(Role.VIEWER)
        found = await _detail(client, drawing, marked["arun"])
        response = await client.post(
            _url(drawing, f"entries/{marked['arun']}/accept"),
            json={"ai_result_id": found["ai_result_id"]},
        )
        assert response.status_code == 403
        assert (await client.post(_url(drawing, "bulk-confirm"))).status_code == 403

    async def test_an_evaluator_may_decide(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
    ) -> None:
        await signed_in_as(Role.EVALUATOR)
        found = await _detail(client, drawing, marked["arun"])
        response = await client.post(
            _url(drawing, f"entries/{marked['arun']}/accept"),
            json={"ai_result_id": found["ai_result_id"]},
        )
        assert response.status_code == 200

    async def test_a_finalised_contest_is_not_changed(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
        sync_engine: Engine,
    ) -> None:
        found = await _detail(client, drawing, marked["arun"])
        with SyncSession(sync_engine) as db:
            db.execute(
                update(Evaluation)
                .where(Evaluation.id == drawing.id)
                .values(status=EvaluationStatus.FINALISED.value, finalised_at=Evaluation.created_at)
            )
            db.commit()
        response = await client.post(
            _url(drawing, f"entries/{marked['arun']}/accept"),
            json={"ai_result_id": found["ai_result_id"]},
        )
        assert response.status_code == 409

    async def test_search_finds_by_school(
        self, client: AsyncClient, drawing: Evaluation, marked: Any
    ) -> None:
        await _rule(client, drawing, EVERYBODY)
        assert len(await _queue(client, drawing, q="achyuta")) == 3
        assert await _queue(client, drawing, q="nobody") == []

    async def test_one_batch_shows_only_what_that_run_marked(
        self,
        client: AsyncClient,
        drawing: Evaluation,
        marked: dict[str, uuid.UUID],
    ) -> None:
        await _rule(client, drawing, EVERYBODY)
        first = (await client.get(_url(drawing, "evaluate"))).json()["data"]["runs"][0]["id"]
        assert len(await _queue(client, drawing, run=first)) == 3
        # The batch narrows the rule's picks; it does not replace them.
        await _rule(client, drawing, NOBODY)
        assert await _queue(client, drawing, run=first) == []
        response = await client.get(
            _url(drawing, "human-check/queue"), params={"run": str(uuid.uuid4())}
        )
        assert response.status_code == 404
