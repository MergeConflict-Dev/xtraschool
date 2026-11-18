"""The folder tree (PT-008).

Two queries carry the module and they are opposites: everything below a
folder, and everything above it. The rest is bookkeeping, and the tests
that matter are the ones where a path could match something it should not.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable

from httpx import AsyncClient

from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]


async def _folder(
    client: AsyncClient, evaluation_id: uuid.UUID, name: str, kind: str = "state", **extra: object
) -> dict:
    response = await client.post(
        f"/api/evaluations/{evaluation_id}/folders",
        json={"name": name, "kind": kind, **extra},
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]


async def _state_with_classes(
    client: AsyncClient, evaluation_id: uuid.UUID, state: str, *classes: str
) -> tuple[dict, list[dict]]:
    root = await _folder(client, evaluation_id, state)
    made = [
        await _folder(client, evaluation_id, name, "class", parent_id=root["id"])
        for name in classes
    ]
    return root, made


class TestTheGate:
    async def test_a_viewer_may_read_but_not_build(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.VIEWER)

        assert (await client.get(f"/api/evaluations/{contest.id}/folders")).status_code == 200
        response = await client.post(
            f"/api/evaluations/{contest.id}/folders", json={"name": "Kerala", "kind": "state"}
        )
        assert response.status_code == 403

    async def test_a_scoped_grant_reaches_only_its_own_contest(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """The reason these routes are nested under the evaluation. A
        top-level /folders/{id} would name no contest, and a grant made on
        one would authorise reading another's structure."""
        mine = make_evaluation("Mine")
        theirs = make_evaluation("Theirs")
        await signed_in_as(Role.ORGANISER, evaluation_id=mine.id)

        assert (await client.get(f"/api/evaluations/{mine.id}/folders")).status_code == 200
        assert (await client.get(f"/api/evaluations/{theirs.id}/folders")).status_code == 403


class TestBuilding:
    async def test_a_state_holds_its_classes(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _state_with_classes(client, contest.id, "Kerala", "Class 3", "Class 4")

        tree = (await client.get(f"/api/evaluations/{contest.id}/folders")).json()["data"]
        assert [node["name"] for node in tree] == ["Kerala"]
        assert [child["name"] for child in tree[0]["children"]] == ["Class 3", "Class 4"]
        assert tree[0]["children"][0]["depth"] == 1

    async def test_two_siblings_of_one_name_are_refused(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """A report grouped by folder would show Class 3 twice with the
        students split between them, and nothing would say why."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _folder(client, contest.id, "Kerala")

        response = await client.post(
            f"/api/evaluations/{contest.id}/folders",
            json={"name": "kerala", "kind": "state"},
        )
        assert response.status_code == 409

    async def test_the_same_name_under_different_parents_is_fine(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """Every state has a Class 3. The uniqueness is per parent."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        kerala, _ = await _state_with_classes(client, contest.id, "Kerala", "Class 3")
        goa, _ = await _state_with_classes(client, contest.id, "Goa", "Class 3")

        assert kerala["id"] != goa["id"]

    async def test_the_name_is_tidied(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        assert (await _folder(client, contest.id, "  Tamil   Nadu "))["name"] == "Tamil Nadu"

    async def test_a_folder_in_another_contest_cannot_be_a_parent(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """Otherwise one contest's tree could be grafted onto another's."""
        mine = make_evaluation("Mine")
        theirs = make_evaluation("Theirs")
        await signed_in_as(Role.ORGANISER)
        elsewhere = await _folder(client, theirs.id, "Kerala")

        response = await client.post(
            f"/api/evaluations/{mine.id}/folders",
            json={"name": "Class 3", "kind": "class", "parent_id": elsewhere["id"]},
        )
        assert response.status_code == 404

    async def test_an_unknown_contest_is_a_404(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        response = await client.post(
            f"/api/evaluations/{uuid.uuid4()}/folders",
            json={"name": "Kerala", "kind": "state"},
        )
        assert response.status_code == 404


class TestGoingDown:
    async def test_a_subtree_includes_the_folder_itself(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """ "Evaluate this state" means the state's own entries as well as
        its classes'. Excluding it would surprise whoever clicked."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        kerala, _ = await _state_with_classes(client, contest.id, "Kerala", "Class 3", "Class 4")

        rows = (
            await client.get(f"/api/evaluations/{contest.id}/folders/{kerala['id']}/subtree")
        ).json()["data"]
        assert [row["name"] for row in rows] == ["Kerala", "Class 3", "Class 4"]

    async def test_a_subtree_stops_at_its_own_branch(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        kerala, _ = await _state_with_classes(client, contest.id, "Kerala", "Class 3")
        await _state_with_classes(client, contest.id, "Goa", "Class 3")

        rows = (
            await client.get(f"/api/evaluations/{contest.id}/folders/{kerala['id']}/subtree")
        ).json()["data"]
        assert [row["name"] for row in rows] == ["Kerala", "Class 3"]

    async def test_a_leaf_is_its_own_subtree(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        _, (class3,) = await _state_with_classes(client, contest.id, "Kerala", "Class 3")

        rows = (
            await client.get(f"/api/evaluations/{contest.id}/folders/{class3['id']}/subtree")
        ).json()["data"]
        assert [row["name"] for row in rows] == ["Class 3"]


class TestGoingUp:
    async def test_ancestors_are_nearest_first(
        self,
        db_session: object,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
    ) -> None:
        """The order a resolver wants: the first ancestor holding a value
        is the answer."""
        from sqlalchemy import select

        from extraschool_api.models.folder import Folder
        from extraschool_api.services import folders as service

        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        kerala, (class3,) = await _state_with_classes(client, contest.id, "Kerala", "Class 3")

        row = (
            await db_session.execute(  # type: ignore[attr-defined]
                select(Folder).where(Folder.id == uuid.UUID(class3["id"]))
            )
        ).scalar_one()
        assert service.ancestor_ids(row) == [
            uuid.UUID(class3["id"]),
            uuid.UUID(kerala["id"]),
        ]

    async def test_the_nearest_ancestor_wins(
        self,
        db_session: object,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
    ) -> None:
        """A contest sets one default rubric and a single class overrides
        it. The rubric tables arrive with PT-009; the walk is complete and
        testable without them, which is why it takes a mapping."""
        from extraschool_api.services import folders as service

        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        kerala, (class3,) = await _state_with_classes(client, contest.id, "Kerala", "Class 3")

        only_the_state = {uuid.UUID(kerala["id"]): "state rubric"}
        assert (
            await service.resolve_upwards(
                db_session,  # type: ignore[arg-type]
                contest.id,
                uuid.UUID(class3["id"]),
                holders=only_the_state,
            )
            == "state rubric"
        )

        both = {**only_the_state, uuid.UUID(class3["id"]): "class rubric"}
        assert (
            await service.resolve_upwards(
                db_session,  # type: ignore[arg-type]
                contest.id,
                uuid.UUID(class3["id"]),
                holders=both,
            )
            == "class rubric"
        )

    async def test_nothing_attached_anywhere_resolves_to_nothing(
        self,
        db_session: object,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
    ) -> None:
        from extraschool_api.services import folders as service

        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        _, (class3,) = await _state_with_classes(client, contest.id, "Kerala", "Class 3")

        assert (
            await service.resolve_upwards(
                db_session,  # type: ignore[arg-type]
                contest.id,
                uuid.UUID(class3["id"]),
                holders={},
            )
            is None
        )


class TestChanging:
    async def test_it_renames(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        kerala = await _folder(client, contest.id, "Kerela")

        body = (
            await client.patch(
                f"/api/evaluations/{contest.id}/folders/{kerala['id']}",
                json={"name": "Kerala"},
            )
        ).json()["data"]
        assert body["name"] == "Kerala"

    async def test_renaming_onto_a_sibling_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _folder(client, contest.id, "Kerala")
        goa = await _folder(client, contest.id, "Goa")

        response = await client.patch(
            f"/api/evaluations/{contest.id}/folders/{goa['id']}", json={"name": "Kerala"}
        )
        assert response.status_code == 409

    async def test_a_rename_keeps_the_subtree_intact(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """The path is made of ids, so a rename touches one row. A path of
        slugs would have left every descendant disagreeing with it."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        kerala, _ = await _state_with_classes(client, contest.id, "Kerela", "Class 3")

        await client.patch(
            f"/api/evaluations/{contest.id}/folders/{kerala['id']}", json={"name": "Kerala"}
        )
        rows = (
            await client.get(f"/api/evaluations/{contest.id}/folders/{kerala['id']}/subtree")
        ).json()["data"]
        assert [row["name"] for row in rows] == ["Kerala", "Class 3"]

    async def test_a_leaf_can_be_deleted(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        _, (class3,) = await _state_with_classes(client, contest.id, "Kerala", "Class 3")

        assert (
            await client.delete(f"/api/evaluations/{contest.id}/folders/{class3['id']}")
        ).status_code == 204

        tree = (await client.get(f"/api/evaluations/{contest.id}/folders")).json()["data"]
        assert tree[0]["children"] == []

    async def test_a_folder_with_children_cannot_be_deleted(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        """The foreign key cascades, so this would take the classes without
        a word. Somebody clearing out one empty class should not be able to
        remove a whole state with the same click."""
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        kerala, _ = await _state_with_classes(client, contest.id, "Kerala", "Class 3")

        response = await client.delete(f"/api/evaluations/{contest.id}/folders/{kerala['id']}")
        assert response.status_code == 409
        assert "Empty it first" in response.json()["detail"]


class TestTheTree:
    async def test_an_empty_contest_has_an_empty_tree(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        contest = make_evaluation()
        await signed_in_as(Role.VIEWER)
        assert (await client.get(f"/api/evaluations/{contest.id}/folders")).json()["data"] == []

    async def test_two_contests_do_not_see_each_other(
        self, client: AsyncClient, signed_in_as: SignIn, make_evaluation: MakeEvaluation
    ) -> None:
        mine = make_evaluation("Mine")
        theirs = make_evaluation("Theirs")
        await signed_in_as(Role.ORGANISER)
        await _folder(client, mine.id, "Kerala")
        await _folder(client, theirs.id, "Goa")

        tree = (await client.get(f"/api/evaluations/{mine.id}/folders")).json()["data"]
        assert [node["name"] for node in tree] == ["Kerala"]

    async def test_deleting_the_contest_takes_its_folders(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        db_session: object,
    ) -> None:
        """A cascade, so an archived contest cleared out by hand does not
        leave a tree behind pointing at nothing."""
        from sqlalchemy import delete, func, select

        from extraschool_api.models.evaluation import Evaluation as Model
        from extraschool_api.models.folder import Folder

        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER)
        await _state_with_classes(client, contest.id, "Kerala", "Class 3")

        await db_session.execute(delete(Model).where(Model.id == contest.id))  # type: ignore[attr-defined]
        await db_session.commit()  # type: ignore[attr-defined]

        left = (
            await db_session.execute(  # type: ignore[attr-defined]
                select(func.count()).select_from(Folder)
            )
        ).scalar_one()
        assert left == 0
