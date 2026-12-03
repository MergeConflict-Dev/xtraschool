"""Roles, grants and the privilege matrix (SH-014).

Two halves. The matrix itself is pure and tested without a database, because
it is a statement about the product rather than about the code: these tests
are the readable form of "what may a Judge do", and they should fail loudly
when somebody widens a role.

The second half is the gate — that the matrix is actually enforced on real
endpoints, that a scoped grant does not leak into another evaluation, and
that a grant removed is a privilege lost.
"""

from __future__ import annotations

import itertools
from collections.abc import Awaitable, Callable

import pytest
from httpx import AsyncClient
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.security.permissions import (
    ROLE_PERMISSIONS,
    Permission,
    Role,
    allows,
    permissions_for,
)

SignIn = Callable[..., Awaitable[User]]


class TestTheMatrix:
    """What each role may do, stated once."""

    def test_every_role_has_an_entry(self) -> None:
        """A role with no entry would raise KeyError at the gate.

        Which fails closed, so it is not a security hole -- but it is a role
        that cannot do anything at all, discovered by whoever was granted it
        rather than here.
        """
        assert set(ROLE_PERMISSIONS) == set(Role)

    def test_an_examiner_can_only_read_words_and_write_results(self) -> None:
        """DEVELOPMENT.md 3.3, in its own words.

        The account lives on a laptop that is carried into a school hall, so
        what it cannot reach is the blast radius if one is lost.
        """
        assert ROLE_PERMISSIONS[Role.EXAMINER] == frozenset(
            {Permission.WORDS_READ, Permission.EXAM_SYNC, Permission.EXAM_RESULTS_WRITE}
        )

    @pytest.mark.parametrize(
        "forbidden",
        [
            Permission.WORDS_WRITE,
            Permission.EVALUATIONS_READ,
            Permission.ENTRIES_READ,
            Permission.RESULTS_READ,
            Permission.USERS_READ,
            Permission.AUDIT_READ,
            Permission.HUMAN_CHECK,
        ],
    )
    def test_an_examiner_cannot(self, forbidden: Permission) -> None:
        assert not allows(frozenset({Role.EXAMINER}), forbidden)

    def test_a_viewer_can_only_read(self) -> None:
        writes = {p for p in ROLE_PERMISSIONS[Role.VIEWER] if not p.value.endswith(":read")}
        assert writes == set()

    def test_the_portal_roles_are_the_four_the_client_asked_for(self) -> None:
        """Admin, Organiser, Evaluator, Viewer -- and Examiner for the app."""
        assert {r.value for r in Role} == {"admin", "organiser", "evaluator", "viewer", "examiner"}

    def test_an_evaluator_does_the_human_check(self) -> None:
        """Which is what the dropped Judge role existed for."""
        assert allows(frozenset({Role.EVALUATOR}), Permission.HUMAN_CHECK)

    def test_an_evaluator_cannot_change_the_rubric(self) -> None:
        """Changing it after entries exist invalidates marks already made."""
        assert not allows(frozenset({Role.EVALUATOR}), Permission.RUBRIC_WRITE)

    def test_an_organiser_cannot_manage_accounts_or_read_the_audit_log(self) -> None:
        """Those are the platform's, not a contest's."""
        assert not allows(frozenset({Role.ORGANISER}), Permission.USERS_WRITE)
        assert not allows(frozenset({Role.ORGANISER}), Permission.AUDIT_READ)

    def test_only_an_admin_may_delete_a_contest(self) -> None:
        """It cannot be taken back. Everybody else archives."""
        holders = {
            role for role in Role if allows(frozenset({role}), Permission.EVALUATIONS_DELETE)
        }
        assert holders == {Role.ADMIN}

    def test_an_evaluator_may_upload_the_master_but_not_remove_students(self) -> None:
        assert allows(frozenset({Role.EVALUATOR}), Permission.STUDENTS_WRITE)
        assert not allows(frozenset({Role.EVALUATOR}), Permission.STUDENTS_REMOVE)
        assert allows(frozenset({Role.ORGANISER}), Permission.STUDENTS_REMOVE)

    def test_the_roles_nest(self) -> None:
        """Viewer ⊆ Evaluator ⊆ Organiser ⊆ Admin.

        Not a rule the code enforces, but a property worth noticing if it
        ever stops holding: a break means somebody has made a senior role
        unable to do something a junior one can, which is nearly always a
        mistake rather than a decision.
        """
        ladder = [Role.VIEWER, Role.EVALUATOR, Role.ORGANISER, Role.ADMIN]
        for lower, higher in itertools.pairwise(ladder):
            assert ROLE_PERMISSIONS[lower] <= ROLE_PERMISSIONS[higher], f"{lower} ⊄ {higher}"

    def test_an_examiner_is_outside_the_ladder(self) -> None:
        """Deliberately not a junior Viewer: it can do something a Viewer
        cannot (write exam results) and cannot do things a Viewer can."""
        assert not ROLE_PERMISSIONS[Role.EXAMINER] <= ROLE_PERMISSIONS[Role.VIEWER]

    def test_admin_holds_every_permission(self) -> None:
        """Every permission is reachable. One that no role grants is dead
        code at best, and at worst an endpoint nobody can ever call."""
        assert ROLE_PERMISSIONS[Role.ADMIN] | ROLE_PERMISSIONS[Role.EXAMINER] == set(Permission)

    def test_holding_two_roles_is_the_union_not_the_intersection(self) -> None:
        """An Organiser on one evaluation and a Viewer on another is an
        Organiser when acting on the first."""
        both = permissions_for(frozenset({Role.ORGANISER, Role.VIEWER}))
        assert Permission.WORDS_WRITE in both

    def test_no_roles_means_no_permissions(self) -> None:
        """A signed-in account with no grant can do nothing. Which is what a
        brand new account is, until somebody gives it a role."""
        assert permissions_for(frozenset()) == frozenset()


class TestTheGate:
    """That the matrix is enforced, on real endpoints."""

    async def test_a_signed_in_user_with_no_grant_is_refused(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as()
        response = await client.get("/api/words")
        assert response.status_code == 403
        assert response.json()["code"] == "forbidden"

    async def test_an_examiner_may_read_words(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.EXAMINER)
        assert (await client.get("/api/words")).status_code == 200

    async def test_an_examiner_may_not_edit_the_word_list(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """The one that matters. An examiner account is on a laptop in a
        school hall; it draws from the national word list and must not be
        able to change it."""
        await signed_in_as(Role.EXAMINER)
        response = await client.post(
            "/api/words", json={"word": "interloper", "level": 1, "scope": "state"}
        )
        assert response.status_code == 403

    async def test_a_viewer_may_read_but_not_write(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.VIEWER)
        assert (await client.get("/api/words")).status_code == 200
        assert (
            await client.post("/api/words", json={"word": "atlas", "level": 1})
        ).status_code == 403

    async def test_an_organiser_may_write(self, client: AsyncClient, signed_in_as: SignIn) -> None:
        await signed_in_as(Role.ORGANISER)
        response = await client.post("/api/words", json={"word": "atlas", "level": 1})
        assert response.status_code == 201

    async def test_the_refusal_does_not_say_which_role_was_missing(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        """It is logged, not returned. Telling a caller exactly which grant
        would have worked maps the privilege model for them."""
        await signed_in_as(Role.VIEWER)
        body = (await client.post("/api/words", json={"word": "atlas", "level": 1})).json()
        assert "organiser" not in body["detail"].lower()
        assert "admin" not in body["detail"].lower()

    async def test_an_unauthenticated_request_is_401_not_403(self, client: AsyncClient) -> None:
        """Different problems with different answers: one means sign in, the
        other means signing in again will not help."""
        assert (await client.get("/api/words")).status_code == 401


class TestScope:
    """A grant is `(user, role, evaluation_id|null)`, and the id matters."""

    async def test_a_scoped_grant_does_not_authorise_unscoped_endpoints(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: Callable[..., Evaluation],
    ) -> None:
        """The word list belongs to no evaluation.

        Someone made an Organiser of one contest has not been made keeper of
        the national word list, and this is the check that keeps those
        separate. A scoped grant is not a weaker global one -- it says
        nothing at all outside its evaluation.
        """
        # A real contest, because role_grants.evaluation_id has had a
        # foreign key since PT-003 -- an invented uuid cannot be granted on.
        contest = make_evaluation()
        await signed_in_as(Role.ORGANISER, evaluation_id=contest.id)
        assert (await client.get("/api/words")).status_code == 403

    async def test_a_global_grant_authorises_everything_it_covers(
        self, client: AsyncClient, signed_in_as: SignIn
    ) -> None:
        await signed_in_as(Role.ORGANISER)
        assert (await client.get("/api/words")).status_code == 200

    async def test_revoking_a_grant_removes_the_privilege(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        sync_engine: Engine,
    ) -> None:
        """Checked on every request rather than baked into the session.

        A privilege that outlives its grant until the user signs out is how
        somebody removed from a contest keeps marking it for the rest of the
        afternoon.
        """
        user = await signed_in_as(Role.ORGANISER)
        assert (await client.get("/api/words")).status_code == 200

        with SyncSession(sync_engine) as db:
            db.query(RoleGrant).filter(RoleGrant.user_id == user.id).delete()
            db.commit()

        assert (await client.get("/api/words")).status_code == 403

    async def test_the_same_global_grant_cannot_be_stored_twice(
        self, make_user: Callable[..., User], grant: Callable[..., RoleGrant]
    ) -> None:
        """Postgres treats NULLs as distinct, so a plain UNIQUE over
        (user, role, evaluation_id) would accept this -- and then revoking
        the grant once would leave it in force. Hence the partial index."""
        from sqlalchemy.exc import IntegrityError

        user = make_user(email="dupe@extraschool.example")
        grant(user, Role.VIEWER)
        with pytest.raises(IntegrityError):
            grant(user, Role.VIEWER)
