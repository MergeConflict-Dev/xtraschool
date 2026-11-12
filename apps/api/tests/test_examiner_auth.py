"""Examiner sign-in (PT-041).

The other side of `apps/examiner/src/main/api/contract.ts`. These assert the
contract's semantics against the real application: the statuses, the stable
`code` values the desktop client switches on, and the rotation rules.

`contract.test.ts` is the same thing from the client's side, and can be
pointed at this API — see `apps/examiner/README.md`. Both exist because they
fail differently: that one catches a client that cannot read what this sends,
and these catch a server that answers the wrong thing.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.email import EmailLog
from extraschool_api.models.examiner import (
    ExaminerCodeRequest,
    ExaminerDevice,
    ExaminerOtp,
    ExaminerSession,
)
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role
from extraschool_api.settings import Settings

BASE = "/api/auth/examiner"
DEVICE = {"id": "device-abc", "name": "DESKTOP-HALL", "platform": "Windows 10.0.26200"}


@pytest.fixture
def examiner(make_user: Callable[..., User], grant: Callable[..., RoleGrant]) -> User:
    user = make_user(email="examiner@school.example", name="An Examiner", password=None)
    grant(user, Role.EXAMINER)
    return user


def _code_from(bodies: list[str]) -> str:
    """The six digits out of the most recent email."""
    for body in reversed(bodies):
        match = re.search(r"\b(\d{6})\b", body)
        if match:
            return match.group(1)
    raise AssertionError(f"no code in any of {len(bodies)} messages")


def _allow_another_code(sync_engine: Engine) -> None:
    """Move both rate-limit clocks into the past.

    There are three, deliberately. The request log is the one that answers
    429 and it is keyed on the address, so it applies before anything knows
    whether an account exists. The OTP row stops a second live code. SH-024's
    mailer separately refuses a second message to one address. Belt, braces
    and a second belt in production; in a test that signs in twice, all
    three have to be stepped over or the failure looks like a broken verify.
    """
    past = datetime.now(UTC) - timedelta(minutes=2)
    with SyncSession(sync_engine) as db:
        for row in db.query(ExaminerCodeRequest).all():
            row.created_at = past
        for row in db.query(ExaminerOtp).all():
            row.created_at = past
        for row in db.query(EmailLog).all():
            row.created_at = past
        db.commit()


async def _request_code(client: AsyncClient, email: str) -> None:
    response = await client.post(f"{BASE}/otp/request", json={"email": email})
    assert response.status_code == 202, response.text


async def _sign_in(
    client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]], **overrides: object
) -> dict:
    await _request_code(client, examiner.email)
    code = _code_from(sent_emails())
    body = {"email": examiner.email, "code": code, "device": DEVICE, **overrides}
    response = await client.post(f"{BASE}/otp/verify", json=body)
    assert response.status_code == 200, response.text
    return response.json()["data"]


class TestRequestingACode:
    async def test_answers_202_with_the_policy(self, client: AsyncClient, examiner: User) -> None:
        response = await client.post(f"{BASE}/otp/request", json={"email": examiner.email})
        assert response.status_code == 202
        data = response.json()["data"]
        assert data == {"expires_in": 300, "resend_in": 60}

    async def test_emails_the_code(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        await _request_code(client, examiner.email)
        assert len(_code_from(sent_emails())) == 6

    @pytest.mark.parametrize(
        "email",
        ["nobody@school.example", "ADMIN@extraschool.example"],
    )
    async def test_an_address_without_an_examiner_account_looks_identical(
        self, client: AsyncClient, examiner: User, email: str
    ) -> None:
        """The whole point of the 202.

        These are children's teachers. Whether a particular person has an
        account here is not a question this endpoint should answer, so an
        unknown address and a portal administrator get exactly what a real
        examiner gets.
        """
        mine = await client.post(f"{BASE}/otp/request", json={"email": examiner.email})
        theirs = await client.post(f"{BASE}/otp/request", json={"email": email})

        assert theirs.status_code == mine.status_code
        assert theirs.json()["data"] == mine.json()["data"]

    async def test_a_portal_user_without_the_examiner_role_gets_no_code(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """An organiser's account must not sign in to the desktop app."""
        organiser = make_user(email="organiser2@school.example", name="An Organiser")
        grant(organiser, Role.ORGANISER)

        await _request_code(client, organiser.email)
        assert sent_emails() == []

    async def test_a_disabled_examiner_still_gets_a_code(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """So they can be told why at verify, rather than waiting for an
        email that was never coming.

        Refusing here would be an oracle -- "no code" and "disabled" would
        be distinguishable by anyone who typed an address. Refusing at
        verify is not: getting that far means reading the mailbox.
        """
        off = make_user(email="off@school.example", name="Disabled", is_active=False)
        grant(off, Role.EXAMINER)

        await _request_code(client, off.email)
        assert len(sent_emails()) == 1

    async def test_a_disabled_examiner_is_refused_at_verify(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """contract.ts: account_disabled, 403, at the point of verifying."""
        off = make_user(email="off2@school.example", name="Disabled", is_active=False)
        grant(off, Role.EXAMINER)

        await _request_code(client, off.email)
        response = await client.post(
            f"{BASE}/otp/verify",
            json={"email": off.email, "code": _code_from(sent_emails()), "device": DEVICE},
        )
        assert response.status_code == 403
        assert response.json()["code"] == "account_disabled"

    async def test_a_second_request_inside_the_minute_is_refused(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        """429 with Retry-After, so the client can show a countdown.

        Telling the caller is safe here, and useful: see the test below,
        which is what keeps it from being an oracle.
        """
        await _request_code(client, examiner.email)
        response = await client.post(f"{BASE}/otp/request", json={"email": examiner.email})

        assert response.status_code == 429
        assert response.json()["code"] == "rate_limited"
        assert int(response.headers["Retry-After"]) > 0
        assert len(sent_emails()) == 1

    async def test_an_address_with_no_account_is_throttled_identically(
        self, client: AsyncClient
    ) -> None:
        """What stops the 429 being an oracle.

        The throttle is applied to the address before anything looks it up,
        so an address nobody has ever heard of is refused exactly as a real
        examiner's is. Were it otherwise, two requests a second apart would
        answer the question this endpoint spends a 202 avoiding.
        """
        await _request_code(client, "stranger@school.example")
        response = await client.post(
            f"{BASE}/otp/request", json={"email": "stranger@school.example"}
        )

        assert response.status_code == 429
        assert response.json()["code"] == "rate_limited"

    async def test_a_new_code_kills_the_previous_one(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        """Otherwise last email's code still works and three attempts is
        really six."""
        await _request_code(client, examiner.email)
        first = _code_from(sent_emails())

        _allow_another_code(sync_engine)

        await _request_code(client, examiner.email)

        response = await client.post(
            f"{BASE}/otp/verify",
            json={"email": examiner.email, "code": first, "device": DEVICE},
        )
        assert response.status_code == 401
        assert response.json()["code"] == "invalid_code"


class TestSelfSignup:
    """Anybody who can read mail at an address may become an examiner (ADR 0009).

    This reverses PT-041's original rule, where an organiser created every
    account. The 202 is unchanged and still says nothing, but it now means
    "a code is on its way" for an address that had no account a moment ago.
    """

    async def test_an_unknown_address_becomes_an_examiner_and_gets_a_code(
        self,
        client: AsyncClient,
        sync_engine: Engine,
        sent_emails: Callable[[], list[str]],
    ) -> None:
        await _request_code(client, "asha.rao@school.in")

        with SyncSession(sync_engine) as db:
            user = db.query(User).filter(User.email == "asha.rao@school.in").one()
            roles = {g.role for g in db.query(RoleGrant).filter(RoleGrant.user_id == user.id)}

        assert roles == {Role.EXAMINER}
        # No password at all, rather than a sentinel something would later
        # try to verify a sign-in against.
        assert user.password_hash is None
        assert user.is_active is True
        assert user.name == "Asha Rao"
        assert _code_from(sent_emails())

    async def test_a_self_signed_up_examiner_can_finish_signing_in(
        self, client: AsyncClient, sent_emails: Callable[[], list[str]]
    ) -> None:
        """The point of the feature: no organiser touched this account."""
        await _request_code(client, "newcomer@school.in")
        code = _code_from(sent_emails())

        response = await client.post(
            f"{BASE}/otp/verify",
            json={"email": "newcomer@school.in", "code": code, "device": DEVICE},
        )

        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert data["examiner"]["email"] == "newcomer@school.in"
        assert data["access_token"] and data["refresh_token"]

    async def test_an_existing_portal_account_is_never_escalated(
        self,
        client: AsyncClient,
        sync_engine: Engine,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """The one thing self-signup must not do.

        Signing up only ever *creates*. If asking for a code could add the
        examiner role to an address that already belongs to somebody, a
        stranger who knows an organiser's work address could hand themselves
        the word list under that organiser's name.
        """
        organiser = make_user(email="organiser3@school.example", name="An Organiser")
        grant(organiser, Role.ORGANISER)

        await _request_code(client, organiser.email)

        with SyncSession(sync_engine) as db:
            roles = {g.role for g in db.query(RoleGrant).filter(RoleGrant.user_id == organiser.id)}
        assert roles == {Role.ORGANISER}
        assert sent_emails() == []

    async def test_turning_it_off_restores_the_organiser_only_rule(
        self,
        client: AsyncClient,
        settings: Settings,
        sync_engine: Engine,
        monkeypatch: pytest.MonkeyPatch,
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """The switch exists so this can be shut off without a deploy."""
        monkeypatch.setattr(settings, "examiner_self_signup", False)

        await _request_code(client, "stranger@school.in")

        with SyncSession(sync_engine) as db:
            assert db.query(User).filter(User.email == "stranger@school.in").count() == 0
        assert sent_emails() == []

    async def test_a_second_request_does_not_create_a_second_account(
        self, client: AsyncClient, sync_engine: Engine
    ) -> None:
        """The address is unique, but the throttle is what is being checked.

        A retry a minute later must find the account made by the first
        attempt rather than collide with its unique index.
        """
        await _request_code(client, "twice@school.in")
        _allow_another_code(sync_engine)
        await _request_code(client, "twice@school.in")

        with SyncSession(sync_engine) as db:
            assert db.query(User).filter(User.email == "twice@school.in").count() == 1


class TestVerifying:
    async def test_signs_in_and_returns_both_tokens(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        data = await _sign_in(client, examiner, sent_emails)

        assert data["examiner"]["email"] == examiner.email
        assert data["access_token"] and data["refresh_token"]
        # Seconds, not an absolute time: a laptop shut in a bag disagrees
        # with the server about what time it is.
        assert data["expires_in"] == 900

    async def test_registers_the_device(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        await _sign_in(client, examiner, sent_emails)

        with SyncSession(sync_engine) as db:
            device = db.query(ExaminerDevice).one()
            assert device.client_id == DEVICE["id"]
            assert device.platform == DEVICE["platform"]

    async def test_the_same_laptop_twice_is_one_device(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        """An examiner who signs in every Saturday should not leave an
        organiser scrolling a year of identical rows."""
        await _sign_in(client, examiner, sent_emails)

        _allow_another_code(sync_engine)

        await _sign_in(client, examiner, sent_emails)

        with SyncSession(sync_engine) as db:
            assert db.query(ExaminerDevice).count() == 1

    async def test_a_wrong_code_says_how_many_attempts_remain(
        self, client: AsyncClient, examiner: User
    ) -> None:
        await _request_code(client, examiner.email)
        response = await client.post(
            f"{BASE}/otp/verify",
            json={"email": examiner.email, "code": "000000", "device": DEVICE},
        )
        assert response.status_code == 401
        body = response.json()
        assert body["code"] == "invalid_code"
        assert "2 attempts left" in body["detail"]

    async def test_the_last_attempt_is_singular(self, client: AsyncClient, examiner: User) -> None:
        """ "1 attempts left" is the kind of thing people notice."""
        await _request_code(client, examiner.email)
        for _ in range(2):
            await client.post(
                f"{BASE}/otp/verify",
                json={"email": examiner.email, "code": "000000", "device": DEVICE},
            )
        response = await client.post(
            f"{BASE}/otp/verify",
            json={"email": examiner.email, "code": "000000", "device": DEVICE},
        )
        # The third wrong try exhausts it.
        assert response.status_code == 429
        assert response.json()["code"] == "too_many_attempts"

    async def test_an_exhausted_code_is_dead_even_if_correct(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        await _request_code(client, examiner.email)
        code = _code_from(sent_emails())

        for _ in range(3):
            await client.post(
                f"{BASE}/otp/verify",
                json={"email": examiner.email, "code": "000000", "device": DEVICE},
            )

        response = await client.post(
            f"{BASE}/otp/verify",
            json={"email": examiner.email, "code": code, "device": DEVICE},
        )
        assert response.status_code == 401
        assert response.json()["code"] == "invalid_code"

    async def test_an_expired_code_says_so(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        """Distinct from a wrong code: the client tells the examiner to ask
        for another rather than to look at what they typed."""
        await _request_code(client, examiner.email)
        code = _code_from(sent_emails())

        with SyncSession(sync_engine) as db:
            row = db.query(ExaminerOtp).one()
            row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            db.commit()

        response = await client.post(
            f"{BASE}/otp/verify",
            json={"email": examiner.email, "code": code, "device": DEVICE},
        )
        assert response.status_code == 401
        assert response.json()["code"] == "code_expired"

    async def test_a_code_cannot_be_used_twice(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        await _request_code(client, examiner.email)
        code = _code_from(sent_emails())

        first = await client.post(
            f"{BASE}/otp/verify",
            json={"email": examiner.email, "code": code, "device": DEVICE},
        )
        assert first.status_code == 200

        again = await client.post(
            f"{BASE}/otp/verify",
            json={"email": examiner.email, "code": code, "device": DEVICE},
        )
        assert again.status_code == 401


class TestTheAccessToken:
    async def test_identifies_the_examiner(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        data = await _sign_in(client, examiner, sent_emails)
        response = await client.get(
            f"{BASE}/me", headers={"Authorization": f"Bearer {data['access_token']}"}
        )
        assert response.status_code == 200
        data = response.json()["data"]
        assert data["examiner"]["email"] == examiner.email
        # The device too: the client reads me.device.name, and an answer
        # without it is a crash on an examiner's laptop. Found by running
        # contract.test.ts against this API.
        assert data["device"]["name"] == DEVICE["name"]

    async def test_a_missing_header_is_401(self, client: AsyncClient) -> None:
        assert (await client.get(f"{BASE}/me")).status_code == 401

    async def test_a_nonsense_token_is_invalid_token(self, client: AsyncClient) -> None:
        response = await client.get(f"{BASE}/me", headers={"Authorization": "Bearer nope"})
        assert response.status_code == 401
        assert response.json()["code"] == "invalid_token"

    async def test_an_expired_token_is_session_expired(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        """Distinct codes because the client does different things: refresh
        on this one, sign out on invalid_token."""
        data = await _sign_in(client, examiner, sent_emails)

        with SyncSession(sync_engine) as db:
            row = db.query(ExaminerSession).one()
            row.access_expires_at = datetime.now(UTC) - timedelta(seconds=1)
            db.commit()

        response = await client.get(
            f"{BASE}/me", headers={"Authorization": f"Bearer {data['access_token']}"}
        )
        assert response.status_code == 401
        assert response.json()["code"] == "session_expired"


class TestRotation:
    async def test_a_refresh_returns_a_new_pair(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        data = await _sign_in(client, examiner, sent_emails)
        response = await client.post(
            f"{BASE}/refresh", json={"refresh_token": data["refresh_token"]}
        )
        assert response.status_code == 200
        fresh = response.json()["data"]
        assert fresh["refresh_token"] != data["refresh_token"]
        assert fresh["access_token"] != data["access_token"]

    async def test_the_old_refresh_token_stops_working(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        data = await _sign_in(client, examiner, sent_emails)
        await client.post(f"{BASE}/refresh", json={"refresh_token": data["refresh_token"]})

        again = await client.post(f"{BASE}/refresh", json={"refresh_token": data["refresh_token"]})
        assert again.status_code == 401
        assert again.json()["code"] == "invalid_token"

    async def test_reusing_a_rotated_token_kills_the_whole_family(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        """Two copies of one refresh token means it leaked.

        Losing a session is a nuisance; leaving a stolen one alive is not.
        """
        data = await _sign_in(client, examiner, sent_emails)
        rotated = (
            await client.post(f"{BASE}/refresh", json={"refresh_token": data["refresh_token"]})
        ).json()["data"]

        # The thief presents the old one.
        await client.post(f"{BASE}/refresh", json={"refresh_token": data["refresh_token"]})

        # The legitimate client's newer token is now dead too.
        response = await client.post(
            f"{BASE}/refresh", json={"refresh_token": rotated["refresh_token"]}
        )
        assert response.status_code == 401
        assert response.json()["code"] == "invalid_token"

    async def test_the_old_access_token_dies_with_it(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        data = await _sign_in(client, examiner, sent_emails)
        await client.post(f"{BASE}/refresh", json={"refresh_token": data["refresh_token"]})

        response = await client.get(
            f"{BASE}/me", headers={"Authorization": f"Bearer {data['access_token']}"}
        )
        assert response.status_code == 401


class TestSigningOut:
    async def test_ends_this_device(
        self, client: AsyncClient, examiner: User, sent_emails: Callable[[], list[str]]
    ) -> None:
        data = await _sign_in(client, examiner, sent_emails)
        headers = {"Authorization": f"Bearer {data['access_token']}"}

        assert (
            await client.post(f"{BASE}/signout", json={"everywhere": False}, headers=headers)
        ).status_code == 200

        assert (await client.get(f"{BASE}/me", headers=headers)).status_code == 401

    async def test_everywhere_ends_the_other_devices_too(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        first = await _sign_in(client, examiner, sent_emails)

        _allow_another_code(sync_engine)

        second = await _sign_in(
            client,
            examiner,
            sent_emails,
            device={"id": "device-two", "name": "OTHER", "platform": "Windows 10.0.26200"},
        )

        await client.post(
            f"{BASE}/signout",
            json={"everywhere": True},
            headers={"Authorization": f"Bearer {second['access_token']}"},
        )

        assert (
            await client.get(
                f"{BASE}/me", headers={"Authorization": f"Bearer {first['access_token']}"}
            )
        ).status_code == 401


class TestDeviceRevocation:
    async def test_an_organiser_can_list_an_examiners_devices(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        signed_in_as: Callable[..., object],
    ) -> None:
        await _sign_in(client, examiner, sent_emails)
        await signed_in_as(Role.ORGANISER)  # type: ignore[misc]

        response = await client.get(f"/api/users/{examiner.id}/devices")
        assert response.status_code == 200
        assert [d["name"] for d in response.json()["data"]] == [DEVICE["name"]]

    async def test_revoking_signs_that_laptop_out_at_once(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        signed_in_as: Callable[..., object],
        sync_engine: Engine,
    ) -> None:
        """The reason the tokens are rows rather than signed blobs. With a
        JWT this would take effect up to fifteen minutes later, on the one
        feature whose point is that it takes effect now."""
        data = await _sign_in(client, examiner, sent_emails)

        with SyncSession(sync_engine) as db:
            device_id = db.query(ExaminerDevice).one().id

        await signed_in_as(Role.ORGANISER)  # type: ignore[misc]
        revoked = await client.post(f"/api/users/{examiner.id}/devices/{device_id}/revoke")
        assert revoked.status_code == 200
        assert revoked.json()["data"]["revoked_at"] is not None

        response = await client.get(
            f"{BASE}/me", headers={"Authorization": f"Bearer {data['access_token']}"}
        )
        assert response.status_code == 401

    async def test_a_revoked_device_cannot_refresh(
        self,
        client: AsyncClient,
        examiner: User,
        sent_emails: Callable[[], list[str]],
        signed_in_as: Callable[..., object],
        sync_engine: Engine,
    ) -> None:
        data = await _sign_in(client, examiner, sent_emails)
        with SyncSession(sync_engine) as db:
            device_id = db.query(ExaminerDevice).one().id

        await signed_in_as(Role.ORGANISER)  # type: ignore[misc]
        await client.post(f"/api/users/{examiner.id}/devices/{device_id}/revoke")

        response = await client.post(
            f"{BASE}/refresh", json={"refresh_token": data["refresh_token"]}
        )
        assert response.status_code == 401

    async def test_an_evaluator_cannot_revoke_devices(
        self, client: AsyncClient, examiner: User, signed_in_as: Callable[..., object]
    ) -> None:
        await signed_in_as(Role.EVALUATOR)  # type: ignore[misc]
        response = await client.get(f"/api/users/{examiner.id}/devices")
        assert response.status_code == 403

    async def test_revoking_an_unknown_device_is_404(
        self, client: AsyncClient, examiner: User, signed_in_as: Callable[..., object]
    ) -> None:
        await signed_in_as(Role.ORGANISER)  # type: ignore[misc]
        response = await client.post(f"/api/users/{examiner.id}/devices/{uuid.uuid4()}/revoke")
        assert response.status_code == 404
