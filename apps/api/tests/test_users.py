"""Users and privileges (PT-001).

The interesting cases are not the CRUD. They are the ones where a single
click would lock the platform out of itself, and the ones where a privilege
could survive being taken away.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable

import pytest
from httpx import AsyncClient
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.api.errors import ProblemError
from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.services import users as users_service

SignIn = Callable[..., Awaitable[User]]


async def _as_admin(signed_in_as: SignIn) -> User:
    return await signed_in_as(Role.ADMIN)


class TestTheGate:
    async def test_an_organiser_cannot_see_the_user_list(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """Accounts are the platform's, not a contest's."""
        await signed_in_as(Role.ORGANISER)
        assert (await client.get("/api/users")).status_code == 403

    async def test_an_examiner_cannot(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await signed_in_as(Role.EXAMINER)
        assert (await client.get("/api/users")).status_code == 403

    async def test_an_admin_can(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await _as_admin(signed_in_as)
        assert (await client.get("/api/users")).status_code == 200


class TestCreate:
    async def test_creates_an_account_with_its_grants(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await _as_admin(signed_in_as)
        response = await client.post(
            "/api/users",
            json={
                "email": "New.Person@school.example",
                "name": "New Person",
                "grants": [{"role": "evaluator"}],
            },
        )
        assert response.status_code == 201, response.text
        body = response.json()["data"]
        assert body["email"] == "new.person@school.example"
        assert [g["role"] for g in body["grants"]] == ["evaluator"]

    async def test_the_new_account_has_no_password(
        self, client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
    ) -> None:
        """A password an administrator invents is one two people know, and
        it is never rotated afterwards. They are emailed a link instead."""
        await _as_admin(signed_in_as)
        await client.post("/api/users", json={"email": "p@school.example", "name": "P"})

        with SyncSession(sync_engine) as db:
            created = db.query(User).filter(User.email == "p@school.example").one()
            assert created.password_hash is None
            assert created.must_change_password is True

    async def test_it_emails_an_invitation(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        sent_emails: Callable[[], list[str]],
    ) -> None:
        await _as_admin(signed_in_as)
        await client.post("/api/users", json={"email": "invited@school.example", "name": "I"})

        # The body, not the headers -- and what matters in it is that the
        # person is given a working way to set a password, since the account
        # has none and is unusable until they do.
        bodies = sent_emails()
        assert any("/reset?token=" in body for body in bodies), bodies

    async def test_an_account_with_no_grants_is_allowed(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """Deliberately creating somebody who can reach nothing yet is a
        reasonable thing to do before deciding what they will work on."""
        await _as_admin(signed_in_as)
        response = await client.post(
            "/api/users", json={"email": "pending@school.example", "name": "Pending"}
        )
        assert response.status_code == 201
        assert response.json()["data"]["grants"] == []

    async def test_refuses_an_address_that_already_has_an_account(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        admin = await _as_admin(signed_in_as)
        response = await client.post("/api/users", json={"email": admin.email, "name": "Impostor"})
        assert response.status_code == 409
        assert response.json()["code"] == "conflict"

    async def test_the_duplicate_check_ignores_case(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        admin = await _as_admin(signed_in_as)
        response = await client.post(
            "/api/users", json={"email": admin.email.upper(), "name": "Impostor"}
        )
        assert response.status_code == 409

    async def test_refuses_an_unknown_field(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """A misspelled field should be a 422, not a silent no-op."""
        await _as_admin(signed_in_as)
        response = await client.post(
            "/api/users",
            json={"email": "x@school.example", "name": "X", "is_admin": True},
        )
        assert response.status_code == 422


class TestListing:
    async def test_finds_by_part_of_a_name_or_address(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        make_user(email="asha@school.example", name="Asha Venkatesh")
        make_user(email="rohan@school.example", name="Rohan Kumar")

        by_name = (await client.get("/api/users?q=venkat")).json()["data"]
        assert [u["email"] for u in by_name] == ["asha@school.example"]

        by_email = (await client.get("/api/users?q=rohan@")).json()["data"]
        assert [u["email"] for u in by_email] == ["rohan@school.example"]

    async def test_a_percent_sign_is_a_literal(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """Otherwise a search box that returns everything looks like a
        search box that is broken."""
        await _as_admin(signed_in_as)
        make_user(email="odd@school.example", name="100% Cotton")

        assert len((await client.get("/api/users?q=%25")).json()["data"]) == 1

    async def test_filters_by_role(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        await _as_admin(signed_in_as)
        evaluator = make_user(email="evaluator@school.example", name="An Evaluator")
        grant(evaluator, Role.EVALUATOR)
        make_user(email="nobody@school.example", name="No Role")

        rows = (await client.get("/api/users?role=evaluator")).json()["data"]
        assert [u["email"] for u in rows] == ["evaluator@school.example"]

    async def test_a_user_with_the_role_twice_is_listed_once(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
        make_evaluation: Callable[..., Evaluation],
    ) -> None:
        """A join would list them once per grant. One person, one row."""
        await _as_admin(signed_in_as)
        person = make_user(email="busy@school.example", name="Busy")
        # Two real contests: PT-003 gave the column a foreign key.
        grant(person, Role.EVALUATOR, evaluation_id=make_evaluation("One").id)
        grant(person, Role.EVALUATOR, evaluation_id=make_evaluation("Two").id)

        rows = (await client.get("/api/users?role=evaluator")).json()["data"]
        assert len([u for u in rows if u["email"] == "busy@school.example"]) == 1

    async def test_examiner_accounts_are_in_the_list(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        """They were hidden when examiner was all they were.

        An administrator could not then see that the account existed, and so
        could not give it a portal role -- the screen said there was nobody
        there while the database held the person they were looking for. The
        Examiners tab answers the noise the old rule was for.
        """
        await _as_admin(signed_in_as)
        grant(make_user(email="examiner@school.example", name="Only Examiner"), Role.EXAMINER)
        both = make_user(email="both@school.example", name="Both")
        grant(both, Role.EXAMINER)
        grant(both, Role.ORGANISER)
        make_user(email="new@school.example", name="No Role Yet")

        body = (await client.get("/api/users")).json()
        emails = [u["email"] for u in body["data"]]
        assert {
            "examiner@school.example",
            "both@school.example",
            "new@school.example",
        } <= set(emails)

        # Counted as well as listed. The total drives the paging and the
        # tab counts, and a row you can see on a page the footer says is
        # empty is its own bug.
        paged = (await client.get("/api/users?page=1&page_size=1")).json()
        assert paged["meta"]["total"] == len(emails)

        # Still one row each, not one per grant: `both` holds two.
        assert len(emails) == len(set(emails))

        asked = (await client.get("/api/users?role=examiner")).json()["data"]
        assert {u["email"] for u in asked} == {"examiner@school.example", "both@school.example"}

    async def test_filters_by_active(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        make_user(email="off@school.example", name="Disabled", is_active=False)

        active = (await client.get("/api/users?is_active=true")).json()["data"]
        assert "off@school.example" not in [u["email"] for u in active]

    async def test_a_removed_account_is_gone_from_the_list(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        doomed = make_user(email="doomed@school.example", name="Doomed")
        await client.delete(f"/api/users/{doomed.id}")

        rows = (await client.get("/api/users")).json()["data"]
        assert "doomed@school.example" not in [u["email"] for u in rows]

    async def test_refuses_to_sort_by_a_nullable_column(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """last_login_at is null for an account nobody has used, and keyset
        pagination over a nullable column drops rows. Not in the whitelist."""
        await _as_admin(signed_in_as)
        assert (await client.get("/api/users?sort=last_login_at")).status_code == 422


class TestNumberedPages:
    """PT-002. The screen's pager jumps to a page; a cursor cannot.

    DEVELOPMENT.md 3.2 allows offset paging for an admin table, and this is
    the admin table it means.
    """

    async def test_a_page_can_be_asked_for_by_number(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        for index in range(5):
            make_user(email=f"u{index}@school.example", name=f"User {index}")

        second = (await client.get("/api/users?page=2&page_size=2&sort=name")).json()
        first = (await client.get("/api/users?page=1&page_size=2&sort=name")).json()

        assert len(second["data"]) == 2
        # No overlap: page 2 is the next two rows, not the same two again.
        assert not {u["id"] for u in first["data"]} & {u["id"] for u in second["data"]}

    async def test_it_reports_a_total_so_the_pager_has_a_last_page(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        make_user(email="one@school.example", name="One")
        make_user(email="two@school.example", name="Two")

        meta = (await client.get("/api/users?page=1&page_size=1")).json()["meta"]
        # Three, not two: the signed-in administrator is a user as well.
        assert meta["total"] == 3

    async def test_the_filters_still_apply(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """A pager that pages the unfiltered list is worse than no pager:
        the count agrees with nothing on screen."""
        await _as_admin(signed_in_as)
        make_user(email="asha@school.example", name="Asha Venkatesh")
        make_user(email="rohan@school.example", name="Rohan Kumar")

        body = (await client.get("/api/users?page=1&q=venkat")).json()
        assert [u["email"] for u in body["data"]] == ["asha@school.example"]

    async def test_page_wins_over_cursor(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """Both cannot be honoured, and a client that sent both has already
        decided. Erroring would make the screen's first request fragile for
        no gain."""
        await _as_admin(signed_in_as)
        make_user(email="asha@school.example", name="Asha Venkatesh")

        first = (await client.get("/api/users?limit=1&sort=name")).json()
        cursor = first["meta"]["next_cursor"]
        assert cursor

        both = await client.get(f"/api/users?page=1&page_size=50&cursor={cursor}&sort=name")
        assert both.status_code == 200
        assert len(both.json()["data"]) >= 2

    async def test_a_page_past_the_end_is_empty_rather_than_an_error(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """Somebody who filters while on page 6 lands here. An error would
        read as a broken screen; an empty page reads as "nothing matches"."""
        await _as_admin(signed_in_as)
        body = (await client.get("/api/users?page=99")).json()
        assert body["data"] == []


class TestEditing:
    async def test_changes_a_name(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        person = make_user(email="rename@school.example", name="Old Name")

        body = (await client.patch(f"/api/users/{person.id}", json={"name": "New Name"})).json()[
            "data"
        ]
        assert body["name"] == "New Name"

    async def test_refuses_an_address_another_account_holds(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        admin = await _as_admin(signed_in_as)
        person = make_user(email="other@school.example", name="Other")

        response = await client.patch(f"/api/users/{person.id}", json={"email": admin.email})
        assert response.status_code == 409

    async def test_keeping_your_own_address_is_not_a_conflict(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """Saving a form without touching the email field must not fail."""
        await _as_admin(signed_in_as)
        person = make_user(email="same@school.example", name="Same")

        response = await client.patch(
            f"/api/users/{person.id}", json={"email": "same@school.example", "name": "Renamed"}
        )
        assert response.status_code == 200

    async def test_disable_then_enable(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        person = make_user(email="toggle@school.example", name="Toggle")

        off = await client.post(f"/api/users/{person.id}/disable")
        assert off.json()["data"]["is_active"] is False

        on = await client.post(f"/api/users/{person.id}/enable")
        assert on.json()["data"]["is_active"] is True

    async def test_a_removed_user_is_a_404_afterwards(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        person = make_user(email="gone@school.example", name="Gone")
        await client.delete(f"/api/users/{person.id}")

        assert (await client.get(f"/api/users/{person.id}")).status_code == 404

    async def test_a_removed_user_keeps_its_row_so_audit_can_name_them(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: Callable[..., User],
        sync_engine: Engine,
    ) -> None:
        await _as_admin(signed_in_as)
        person = make_user(email="named@school.example", name="Still Named")
        await client.delete(f"/api/users/{person.id}")

        with SyncSession(sync_engine) as db:
            row = db.get(User, person.id)
            assert row is not None
            assert row.name == "Still Named"
            assert row.deleted_at is not None

    async def test_removing_an_account_frees_its_address(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """Somebody who leaves and comes back can have their address back."""
        await _as_admin(signed_in_as)
        person = make_user(email="returning@school.example", name="Returning")
        await client.delete(f"/api/users/{person.id}")

        again = await client.post(
            "/api/users", json={"email": "returning@school.example", "name": "Returning"}
        )
        assert again.status_code == 201


class TestGrants:
    async def test_replaces_the_whole_set(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        """A PUT that merged would make "remove this role" impossible."""
        await _as_admin(signed_in_as)
        person = make_user(email="grants@school.example", name="Grants")
        grant(person, Role.EVALUATOR)
        grant(person, Role.ORGANISER)

        body = (
            await client.put(
                f"/api/users/{person.id}/grants", json={"grants": [{"role": "viewer"}]}
            )
        ).json()["data"]
        assert [g["role"] for g in body["grants"]] == ["viewer"]

    async def test_an_empty_list_removes_every_grant(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        await _as_admin(signed_in_as)
        person = make_user(email="stripped@school.example", name="Stripped")
        grant(person, Role.ORGANISER)

        body = (await client.put(f"/api/users/{person.id}/grants", json={"grants": []})).json()[
            "data"
        ]
        assert body["grants"] == []

    async def test_the_same_grant_twice_is_stored_once(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """The partial unique index would refuse the second insert, so the
        duplicate has to be dropped before it reaches the database."""
        await _as_admin(signed_in_as)
        person = make_user(email="dupes@school.example", name="Dupes")

        response = await client.put(
            f"/api/users/{person.id}/grants",
            json={"grants": [{"role": "viewer"}, {"role": "viewer"}]},
        )
        assert response.status_code == 200
        assert len(response.json()["data"]["grants"]) == 1

    async def test_a_scoped_grant_keeps_its_evaluation(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_user: Callable[..., User],
        make_evaluation: Callable[..., Evaluation],
    ) -> None:
        await _as_admin(signed_in_as)
        person = make_user(email="scoped@school.example", name="Scoped")
        evaluation_id = str(make_evaluation().id)

        body = (
            await client.put(
                f"/api/users/{person.id}/grants",
                json={"grants": [{"role": "evaluator", "evaluation_id": evaluation_id}]},
            )
        ).json()["data"]
        assert body["grants"][0]["evaluation_id"] == evaluation_id

    async def test_a_grant_on_a_contest_that_does_not_exist_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """PT-003 gave the column a foreign key, so this would otherwise be a
        500. Before the key it was worse: the row was written, and a grant
        authorising nothing sat in the table looking like a privilege."""
        await _as_admin(signed_in_as)
        person = make_user(email="nowhere@school.example", name="Nowhere")

        response = await client.put(
            f"/api/users/{person.id}/grants",
            json={"grants": [{"role": "evaluator", "evaluation_id": str(uuid.uuid4())}]},
        )
        assert response.status_code == 404
        assert "contest" in response.json()["detail"]

    async def test_a_new_grant_takes_effect_at_once(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """Checked per request, so somebody promoted does not have to sign
        out and in again."""
        await _as_admin(signed_in_as)
        person = make_user(email="promoted@school.example", name="Promoted")

        await client.put(f"/api/users/{person.id}/grants", json={"grants": [{"role": "organiser"}]})
        listed = (await client.get("/api/users?role=organiser")).json()["data"]
        assert "promoted@school.example" in [u["email"] for u in listed]


class TestLockout:
    """The changes that would leave nobody able to administer the platform."""

    async def test_an_admin_cannot_remove_themselves(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """Not necessarily a lock-out -- others may exist -- but it is
        irreversible from this screen, and nobody means to do it."""
        admin = await _as_admin(signed_in_as)
        response = await client.delete(f"/api/users/{admin.id}")
        assert response.status_code == 409
        assert "your own" in response.json()["detail"].lower()

    async def test_an_admin_cannot_disable_themselves(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        admin = await _as_admin(signed_in_as)
        assert (await client.post(f"/api/users/{admin.id}/disable")).status_code == 409

    async def test_an_admin_cannot_change_their_own_roles(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        admin = await _as_admin(signed_in_as)
        response = await client.put(
            f"/api/users/{admin.id}/grants", json={"grants": [{"role": "viewer"}]}
        )
        assert response.status_code == 409

    async def test_another_admin_can_be_removed_while_one_remains(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        """The permitted half of the rule, so the refusals above are not
        simply "removing an admin never works"."""
        await _as_admin(signed_in_as)
        other = make_user(email="second-admin@school.example", name="Second Admin")
        await client.put(f"/api/users/{other.id}/grants", json={"grants": [{"role": "admin"}]})

        assert (await client.delete(f"/api/users/{other.id}")).status_code == 200


class TestTheLastAdministratorGuard:
    """`_refuse_if_last_admin`, tested at the service rather than over HTTP.

    It cannot be reached through the API as the matrix stands, and that is
    worth stating rather than discovering. Only a global Admin holds
    USERS_WRITE, so an actor who can call these endpoints is themselves an
    active administrator -- which means a *different* target is never the
    last one, and the same target is already refused by `_refuse_self`.

    The guard is kept because that reasoning is a property of today's
    matrix, not of the code: give USERS_WRITE to another role, or edit
    grants from a script or psql, and the state becomes reachable. A
    lock-out whose only remedy is a database session against production is
    worth a few lines of defence that currently never fire.
    """

    async def test_refuses_removing_the_only_active_admin(
        self,
        db_session: AsyncSession,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        sole = make_user(email="sole@school.example", name="Sole Admin")
        grant(sole, Role.ADMIN)

        with pytest.raises(ProblemError) as raised:
            await users_service.delete_user(db_session, sole.id)
        assert raised.value.status_code == 409
        assert "only administrator" in raised.value.detail.lower()

    async def test_refuses_disabling_the_only_active_admin(
        self,
        db_session: AsyncSession,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        sole = make_user(email="sole2@school.example", name="Sole Admin")
        grant(sole, Role.ADMIN)

        with pytest.raises(ProblemError):
            await users_service.set_active(db_session, sole.id, False)

    async def test_refuses_demoting_the_only_active_admin(
        self,
        db_session: AsyncSession,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        sole = make_user(email="sole3@school.example", name="Sole Admin")
        grant(sole, Role.ADMIN)

        with pytest.raises(ProblemError):
            await users_service.replace_grants(
                db_session, sole.id, [users_service.GrantIn(role=Role.VIEWER)]
            )

    async def test_allows_a_change_that_keeps_them_an_admin(
        self,
        db_session: AsyncSession,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        """Adding a second role to the only administrator is not a demotion,
        and refusing it would make the guard a trap."""
        sole = make_user(email="sole4@school.example", name="Sole Admin")
        grant(sole, Role.ADMIN)

        _, grants = await users_service.replace_grants(
            db_session,
            sole.id,
            [users_service.GrantIn(role=Role.ADMIN), users_service.GrantIn(role=Role.VIEWER)],
        )
        assert sorted(g.role for g in grants) == [Role.ADMIN, Role.VIEWER]

    async def test_allows_it_when_another_admin_exists(
        self,
        db_session: AsyncSession,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        first = make_user(email="first@school.example", name="First Admin")
        second = make_user(email="second@school.example", name="Second Admin")
        grant(first, Role.ADMIN)
        grant(second, Role.ADMIN)

        removed = await users_service.delete_user(db_session, second.id)
        assert removed.deleted_at is not None

    async def test_a_disabled_admin_does_not_count(
        self,
        db_session: AsyncSession,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        """Somebody who cannot sign in cannot administer anything, so they
        are not the safety net the guard is counting."""
        active = make_user(email="active@school.example", name="Active Admin")
        disabled = make_user(
            email="disabled@school.example", name="Disabled Admin", is_active=False
        )
        grant(active, Role.ADMIN)
        grant(disabled, Role.ADMIN)

        with pytest.raises(ProblemError):
            await users_service.delete_user(db_session, active.id)

    async def test_a_scoped_admin_grant_does_not_count(
        self,
        db_session: AsyncSession,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
        make_evaluation: Callable[..., Evaluation],
    ) -> None:
        """An Admin of one evaluation cannot reach the users screen at all,
        so they are no help if the global one goes."""
        globally = make_user(email="global@school.example", name="Global Admin")
        scoped = make_user(email="scoped-admin@school.example", name="Scoped Admin")
        grant(globally, Role.ADMIN)
        grant(scoped, Role.ADMIN, evaluation_id=make_evaluation().id)

        with pytest.raises(ProblemError):
            await users_service.delete_user(db_session, globally.id)


class TestValidation:
    async def test_refuses_a_malformed_address(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await _as_admin(signed_in_as)
        response = await client.post("/api/users", json={"email": "not-an-address", "name": "X"})
        assert response.status_code == 422

    async def test_refuses_an_empty_name(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await _as_admin(signed_in_as)
        response = await client.post(
            "/api/users", json={"email": "blank@school.example", "name": ""}
        )
        assert response.status_code == 422

    async def test_refuses_an_unknown_role(
        self, client: AsyncClient, signed_in_as: SignIn, make_user: Callable[..., User]
    ) -> None:
        await _as_admin(signed_in_as)
        person = make_user(email="role@school.example", name="Role")
        response = await client.put(
            f"/api/users/{person.id}/grants", json={"grants": [{"role": "superuser"}]}
        )
        assert response.status_code == 422

    async def test_a_write_needs_the_csrf_token(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await _as_admin(signed_in_as)
        client.headers.pop("X-CSRF-Token", None)
        response = await client.post(
            "/api/users", json={"email": "csrf@school.example", "name": "C"}
        )
        assert response.status_code == 403
        assert response.json()["code"] == "csrf_failed"
