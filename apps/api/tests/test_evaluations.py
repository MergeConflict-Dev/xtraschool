"""Contests (PT-003).

The CRUD is the boring half. What is worth testing is who can see which
contests -- a list endpoint names no evaluation, so the usual scoped-grant
machinery cannot help it -- and the lifecycle, where a wrong answer either
strands a contest somewhere it cannot leave or quietly lets a finalised one
be edited.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable

from httpx import AsyncClient

from extraschool_api.models.evaluation import Evaluation, EvaluationStatus, Module
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]

DRAWING = {"name": "Drawing 2026", "year": 2026, "module": "drawing", "theme": "My Village"}
HANDWRITING = {"name": "Handwriting 2026", "year": 2026, "module": "handwriting"}


async def _create(client: AsyncClient, **overrides: object) -> dict:
    body = {**DRAWING, **overrides}
    response = await client.post("/api/evaluations", json=body)
    assert response.status_code == 201, response.text
    return response.json()["data"]


class TestTheGate:
    async def test_a_viewer_may_read_but_not_create(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.VIEWER)
        assert (await client.get("/api/evaluations")).status_code == 200
        assert (await client.post("/api/evaluations", json=DRAWING)).status_code == 403

    async def test_an_organiser_may_create(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await signed_in_as(Role.ORGANISER)
        assert (await client.post("/api/evaluations", json=DRAWING)).status_code == 201

    async def test_an_evaluator_may_not_finalise(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """Ending a contest is an organiser's decision, not a marker's."""
        contest = make_evaluation()
        await signed_in_as(Role.EVALUATOR, evaluation_id=contest.id)
        assert (await client.post(f"/api/evaluations/{contest.id}/finalise")).status_code == 403

    async def test_an_examiner_sees_nothing_here(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """An examiner account lives on a laptop in a school hall. The
        Evaluation module is not its business."""
        contest = make_evaluation()
        await signed_in_as(Role.EXAMINER)
        assert (await client.get(f"/api/evaluations/{contest.id}")).status_code == 403
        assert (await client.get("/api/evaluations")).json()["data"] == []


class TestWhoSeesWhat:
    """`GET /evaluations` names no evaluation, so `load_roles` sees global
    grants only. Everything below is the half the repository has to do."""

    async def test_a_global_viewer_sees_every_contest(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        make_evaluation("One")
        make_evaluation("Two")
        await signed_in_as(Role.VIEWER)

        names = [row["name"] for row in (await client.get("/api/evaluations")).json()["data"]]
        assert sorted(names) == ["One", "Two"]

    async def test_a_scoped_evaluator_sees_only_their_own(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """The whole reason the list is filtered rather than gated. Without
        it a judge brought in for one district would read the name, theme and
        student count of every other contest on the platform."""
        mine = make_evaluation("Mine")
        make_evaluation("Somebody else's")
        await signed_in_as(Role.EVALUATOR, evaluation_id=mine.id)

        rows = (await client.get("/api/evaluations")).json()["data"]
        assert [row["name"] for row in rows] == ["Mine"]

    async def test_a_scoped_evaluator_can_open_their_own(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        mine = make_evaluation("Mine")
        await signed_in_as(Role.EVALUATOR, evaluation_id=mine.id)
        assert (await client.get(f"/api/evaluations/{mine.id}")).status_code == 200

    async def test_a_scoped_evaluator_cannot_open_another(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """The other direction, and the one `authorize.py` exists to stop."""
        mine = make_evaluation("Mine")
        theirs = make_evaluation("Theirs")
        await signed_in_as(Role.EVALUATOR, evaluation_id=mine.id)
        assert (await client.get(f"/api/evaluations/{theirs.id}")).status_code == 403

    async def test_somebody_with_no_grant_gets_an_empty_list_not_a_refusal(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """A new account before anybody has given it a role. The portal shows
        an empty screen that says so; a 403 would read as a broken page."""
        make_evaluation()
        await signed_in_as()

        response = await client.get("/api/evaluations")
        assert response.status_code == 200
        assert response.json()["data"] == []


class TestCreate:
    async def test_it_makes_an_open_contest(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        body = await _create(client)

        assert body["status"] == EvaluationStatus.OPEN.value
        assert body["module"] == Module.DRAWING.value
        assert body["theme"] == "My Village"
        assert body["finalised_at"] is None and body["archived_at"] is None

    async def test_handwriting_has_no_theme(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """A 422 against the field, not a 500 from the CHECK. The database
        constraint stays the real guard -- an import goes around the form."""
        await signed_in_as(Role.ORGANISER)
        response = await client.post(
            "/api/evaluations", json={**HANDWRITING, "theme": "My Village"}
        )
        assert response.status_code == 422
        assert "drawing" in response.text

    async def test_a_drawing_contest_may_wait_for_its_theme(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """Set up in March, the brief decided in June."""
        await signed_in_as(Role.ORGANISER)
        body = await _create(client, theme=None)
        assert body["theme"] is None

    async def test_the_same_name_and_year_twice_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """Two rows called "Drawing 2026" is a mis-click, and the second is
        found a week later with half the sheets in it."""
        await signed_in_as(Role.ORGANISER)
        await _create(client)

        response = await client.post("/api/evaluations", json=DRAWING)
        assert response.status_code == 409
        assert "already a contest" in response.json()["detail"]

    async def test_the_same_name_in_another_year_is_fine(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """Contests repeat annually; the name is how people recognise them."""
        await signed_in_as(Role.ORGANISER)
        await _create(client)
        assert (await _create(client, year=2027))["year"] == 2027

    async def test_the_name_is_tidied(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        """A name pasted out of a spreadsheet. The CHECK refuses an untrimmed
        value, so this is the difference between a tidy row and a 500."""
        await signed_in_as(Role.ORGANISER)
        assert (await _create(client, name="  Drawing   2026  "))["name"] == "Drawing 2026"

    async def test_a_year_that_is_a_typo_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        assert (
            await client.post("/api/evaluations", json={**DRAWING, "year": 226})
        ).status_code == 422

    async def test_an_unknown_field_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        response = await client.post("/api/evaluations", json={**DRAWING, "stage": "final"})
        assert response.status_code == 422


class TestEditing:
    async def test_it_renames(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)

        body = (
            await client.patch(f"/api/evaluations/{made['id']}", json={"name": "Drawing 2026 — A"})
        ).json()["data"]
        assert body["name"] == "Drawing 2026 — A"

    async def test_a_rename_alone_keeps_the_theme(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """An absent key and an explicit null are different requests. Without
        that distinction a rename would wipe the brief."""
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)

        body = (
            await client.patch(f"/api/evaluations/{made['id']}", json={"name": "Renamed"})
        ).json()["data"]
        assert body["theme"] == "My Village"

    async def test_an_explicit_null_clears_the_theme(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)

        body = (await client.patch(f"/api/evaluations/{made['id']}", json={"theme": None})).json()[
            "data"
        ]
        assert body["theme"] is None

    async def test_the_module_cannot_be_changed(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """The two are scored by different code against different rubrics.
        Switching after entries exist leaves marks nothing can explain."""
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)

        response = await client.patch(
            f"/api/evaluations/{made['id']}", json={"module": "handwriting"}
        )
        assert response.status_code == 422

    async def test_renaming_into_a_name_already_taken_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        first = await _create(client)
        await _create(client, name="Second")

        response = await client.patch(f"/api/evaluations/{first['id']}", json={"name": "Second"})
        assert response.status_code == 409

    async def test_an_unknown_contest_is_a_404(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        response = await client.patch(f"/api/evaluations/{uuid.uuid4()}", json={"name": "x"})
        assert response.status_code == 404


class TestLifecycle:
    async def test_finalise_then_reopen(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)

        finalised = (await client.post(f"/api/evaluations/{made['id']}/finalise")).json()["data"]
        assert finalised["status"] == "finalised"
        assert finalised["finalised_at"] is not None

        reopened = (await client.post(f"/api/evaluations/{made['id']}/reopen")).json()["data"]
        assert reopened["status"] == "open"
        # Cleared, so the column cannot disagree with the status. When it
        # was finalised belongs in the audit log (SH-015).
        assert reopened["finalised_at"] is None

    async def test_archive_then_reopen(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        """Archiving is reversible on purpose. The acceptance names only
        archive, which would leave a one-way door reached by a mis-click on
        a list; reopen is the inverse of both it and finalise."""
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)

        archived = (await client.post(f"/api/evaluations/{made['id']}/archive")).json()["data"]
        assert archived["status"] == "archived"

        reopened = (await client.post(f"/api/evaluations/{made['id']}/reopen")).json()["data"]
        assert reopened["status"] == "open"
        assert reopened["archived_at"] is None

    async def test_archiving_a_finalised_contest_clears_the_finalised_stamp(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)
        await client.post(f"/api/evaluations/{made['id']}/finalise")

        archived = (await client.post(f"/api/evaluations/{made['id']}/archive")).json()["data"]
        assert archived["status"] == "archived"
        assert archived["finalised_at"] is None

    async def test_finalising_an_archived_contest_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)
        await client.post(f"/api/evaluations/{made['id']}/archive")

        response = await client.post(f"/api/evaluations/{made['id']}/finalise")
        assert response.status_code == 409
        assert "Reopen it" in response.json()["detail"]

    async def test_editing_an_archived_contest_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)
        await client.post(f"/api/evaluations/{made['id']}/archive")

        response = await client.patch(f"/api/evaluations/{made['id']}", json={"name": "New"})
        assert response.status_code == 409

    async def test_the_verbs_are_idempotent(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """A double click on Archive is not an error, and telling somebody it
        is would send them looking for a problem that is not there."""
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)

        assert (await client.post(f"/api/evaluations/{made['id']}/archive")).status_code == 200
        assert (await client.post(f"/api/evaluations/{made['id']}/archive")).status_code == 200

    async def test_archiving_frees_the_name(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """The unique index excludes archived rows, so a contest put away in
        March does not block next year's being called the same thing."""
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)
        await client.post(f"/api/evaluations/{made['id']}/archive")

        assert (await client.post("/api/evaluations", json=DRAWING)).status_code == 201

    async def test_reopening_into_a_name_since_taken_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """The other side of freeing the name. Better a 409 that names the
        other contest than two rows a person tells apart by their id."""
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)
        await client.post(f"/api/evaluations/{made['id']}/archive")
        await _create(client)

        response = await client.post(f"/api/evaluations/{made['id']}/reopen")
        assert response.status_code == 409


class TestListing:
    async def test_it_searches_name_and_theme(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """ "the village one" is how people refer to a drawing contest, and
        the theme is the only place that word appears."""
        make_evaluation("Drawing 2026", module=Module.DRAWING, theme="My Village")
        make_evaluation("Handwriting 2026")
        await signed_in_as(Role.VIEWER)

        by_name = (await client.get("/api/evaluations?q=handwri")).json()["data"]
        assert [row["name"] for row in by_name] == ["Handwriting 2026"]

        by_theme = (await client.get("/api/evaluations?q=village")).json()["data"]
        assert [row["name"] for row in by_theme] == ["Drawing 2026"]

    async def test_it_filters_by_module_and_year(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        make_evaluation("Drawing 2026", module=Module.DRAWING)
        make_evaluation("Handwriting 2025", year=2025)
        await signed_in_as(Role.VIEWER)

        assert len((await client.get("/api/evaluations?module=drawing")).json()["data"]) == 1
        assert len((await client.get("/api/evaluations?year=2025")).json()["data"]) == 1

    async def test_archived_contests_are_listed_unless_filtered_out(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """Hiding them by default makes "where did my contest go" a question
        nobody can answer from the code. The screen filters; the API does not."""
        make_evaluation("Open one")
        make_evaluation("Old one", status=EvaluationStatus.ARCHIVED)
        await signed_in_as(Role.VIEWER)

        assert len((await client.get("/api/evaluations")).json()["data"]) == 2
        only_open = (await client.get("/api/evaluations?status=open")).json()["data"]
        assert [row["name"] for row in only_open] == ["Open one"]

    async def test_a_page_can_be_asked_for_by_number(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        for index in range(5):
            make_evaluation(f"Contest {index}")
        await signed_in_as(Role.VIEWER)

        first = (await client.get("/api/evaluations?page=1&page_size=2&sort=name")).json()
        second = (await client.get("/api/evaluations?page=2&page_size=2&sort=name")).json()

        assert len(second["data"]) == 2
        assert not {row["id"] for row in first["data"]} & {row["id"] for row in second["data"]}

    async def test_an_unknown_sort_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """ "Last activity" is in the design and is not in the whitelist: it
        means the most recent entry or mark, and neither exists yet."""
        await signed_in_as(Role.VIEWER)
        assert (await client.get("/api/evaluations?sort=last_activity")).status_code == 422


class TestShortlist:
    async def test_opening_a_contest_makes_it_recent(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """Without this, "recent" would be a list somebody has to maintain,
        and it would be wrong within a week."""
        contest = make_evaluation()
        await signed_in_as(Role.VIEWER)
        assert (await client.get("/api/evaluations/shortlist")).json()["data"] == []

        await client.get(f"/api/evaluations/{contest.id}")

        rows = (await client.get("/api/evaluations/shortlist")).json()["data"]
        assert [row["name"] for row in rows] == ["Handwriting 2026"]
        assert rows[0]["pinned"] is False

    async def test_a_pin_sits_above_something_merely_opened(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        pinned = make_evaluation("Pinned")
        opened = make_evaluation("Opened")
        await signed_in_as(Role.VIEWER)

        await client.get(f"/api/evaluations/{opened.id}")
        await client.put(f"/api/evaluations/{pinned.id}/pin")

        rows = (await client.get("/api/evaluations/shortlist")).json()["data"]
        assert [row["name"] for row in rows] == ["Pinned", "Opened"]

    async def test_opening_something_does_not_unpin_it(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """Both facts live in one row, so the upsert that records a visit has
        to leave the pin alone."""
        contest = make_evaluation()
        await signed_in_as(Role.VIEWER)

        await client.put(f"/api/evaluations/{contest.id}/pin")
        await client.get(f"/api/evaluations/{contest.id}")

        rows = (await client.get("/api/evaluations/shortlist")).json()["data"]
        assert rows[0]["pinned"] is True

    async def test_unpinning_leaves_it_in_the_recents(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.VIEWER)

        await client.get(f"/api/evaluations/{contest.id}")
        await client.put(f"/api/evaluations/{contest.id}/pin")
        await client.delete(f"/api/evaluations/{contest.id}/pin")

        rows = (await client.get("/api/evaluations/shortlist")).json()["data"]
        assert len(rows) == 1 and rows[0]["pinned"] is False

    async def test_an_archived_contest_drops_off_the_shortlist(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """A shortcut to something put away is a shortcut nobody wants back."""
        await signed_in_as(Role.ORGANISER)
        made = await _create(client)
        await client.get(f"/api/evaluations/{made['id']}")
        assert len((await client.get("/api/evaluations/shortlist")).json()["data"]) == 1

        await client.post(f"/api/evaluations/{made['id']}/archive")
        assert (await client.get("/api/evaluations/shortlist")).json()["data"] == []

    async def test_a_pin_is_one_persons_business(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        make_user: Callable[..., User],
        grant: Callable[..., object],
    ) -> None:
        """Pinning changes nothing for anybody else, which is why it lives in
        a table that decides no permission."""
        contest = make_evaluation()
        await signed_in_as(Role.VIEWER)
        await client.put(f"/api/evaluations/{contest.id}/pin")

        other = make_user(email="other@school.example", name="Other")
        grant(other, Role.VIEWER)
        await client.post("/api/auth/logout")
        signed_in = await client.post(
            "/api/auth/login",
            json={"email": other.email, "password": "correct horse battery staple"},
        )
        client.headers["X-CSRF-Token"] = signed_in.json()["data"]["csrf_token"]

        assert (await client.get("/api/evaluations/shortlist")).json()["data"] == []

    async def test_the_shortlist_is_not_mistaken_for_a_contest_id(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """`/shortlist` is declared before `/{evaluation_id}`. The other way
        round, the path parameter swallows it. PT-043's /export fell in."""
        await signed_in_as(Role.VIEWER)
        assert (await client.get("/api/evaluations/shortlist")).status_code == 200
