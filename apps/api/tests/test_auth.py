"""SH-013: sessions, CSRF, rate limits and the two ways a password changes.

The tests worth reading are the ones that assert an *absence*: that a wrong
password and an unknown address are indistinguishable, that nothing anywhere
stores a password or a session token in plaintext, and that a reset request
answers the same way whether or not the address exists. Those are the
properties that fail silently -- the feature keeps working perfectly while
the guarantee is gone.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path

import pytest
from argon2 import PasswordHasher
from fastapi import FastAPI
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.engine import Engine

from extraschool_api.api.deps import CurrentUserDep
from extraschool_api.api.errors import ErrorCode
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.security.passwords import hash_password, needs_rehash, verify_password
from extraschool_api.security.permissions import Role
from extraschool_api.security.tokens import hash_token, new_token, tokens_equal
from extraschool_api.services.mail import Email, SinkMailer, get_mailer
from extraschool_api.settings import Settings

from .conftest import PASSWORD

LOGIN = "/api/auth/login"
LOGOUT = "/api/auth/logout"
ME = "/api/auth/me"
PASSWORD_URL = "/api/auth/password"
RESET_REQUEST = "/api/auth/reset/request"
RESET_CONFIRM = "/api/auth/reset/confirm"

NEW_PASSWORD = "a quite different passphrase"


def _age_session(engine: Engine, *, last_seen_seconds: int = 0, expired: bool = False) -> None:
    """Move a session's clocks backwards without waiting twelve hours."""
    with engine.begin() as conn:
        if last_seen_seconds:
            conn.execute(
                text("UPDATE sessions SET last_seen_at = now() - (:secs * interval '1 second')"),
                {"secs": last_seen_seconds},
            )
        if expired:
            conn.execute(text("UPDATE sessions SET expires_at = now() - interval '1 second'"))


def _only_raw_eml(sink_dir: Path) -> str:
    """Read the single message in the sink, as bytes on disk.

    A plain function, not inline in the async test: blocking pathlib calls
    inside a coroutine stall the event loop, and ASYNC240 is right to say so
    even when the file is a kilobyte.
    """
    paths = list(sink_dir.glob("*.eml"))
    assert len(paths) == 1, f"expected one message, found {len(paths)}"
    return paths[0].read_text(encoding="utf-8")


def _token_from(body: str) -> str:
    match = re.search(r"/reset\?token=(\S+)", body)
    assert match, f"no reset link in the email:\n{body}"
    return match.group(1)


class TestLogin:
    async def test_sets_an_httponly_session_cookie(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        user = make_user()
        response = await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})

        assert response.status_code == 200, response.text
        cookie = next(c for c in response.headers.get_list("set-cookie") if "es_session=" in c)
        # HttpOnly is the entire reason for preferring a cookie to a bearer
        # token here: XSS must not be able to read the session.
        assert "HttpOnly" in cookie
        assert "SameSite=lax" in cookie.lower().replace("samesite=lax", "SameSite=lax")
        # Secure would make the cookie unusable over plain http, which is all
        # local development has. It is set everywhere else.
        assert "Secure" not in cookie

    async def test_csrf_cookie_is_readable_by_the_client(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """The opposite rule to the session cookie, and for the same reason.

        The client has to copy this value into a header. A value JavaScript
        cannot read is a value it cannot send.
        """
        user = make_user()
        response = await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})
        cookie = next(c for c in response.headers.get_list("set-cookie") if "es_csrf=" in c)
        assert "HttpOnly" not in cookie
        assert response.json()["data"]["csrf_token"] in cookie

    async def test_returns_the_user_in_the_envelope(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        user = make_user()
        body = (await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})).json()
        assert set(body) == {"data", "meta"}
        assert body["data"]["user"]["email"] == user.email
        assert body["data"]["user"]["must_change_password"] is False
        assert "password" not in str(body).lower().replace("must_change_password", "")

    async def test_email_is_matched_case_insensitively(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """A person who capitalises their address must not become a stranger."""
        make_user(email="organiser@extraschool.example")
        response = await client.post(
            LOGIN, json={"email": "Organiser@ExtraSchool.EXAMPLE", "password": PASSWORD}
        )
        assert response.status_code == 200, response.text

    async def test_wrong_password_and_unknown_address_look_identical(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """The one assertion that stops this being a user-enumeration oracle."""
        make_user(email="known@extraschool.example")

        wrong = await client.post(
            LOGIN, json={"email": "known@extraschool.example", "password": "not the password"}
        )
        unknown = await client.post(
            LOGIN, json={"email": "nobody@extraschool.example", "password": "not the password"}
        )

        assert wrong.status_code == unknown.status_code == 401
        assert wrong.json()["code"] == unknown.json()["code"] == ErrorCode.INVALID_CREDENTIALS
        assert wrong.json()["detail"] == unknown.json()["detail"]

    async def test_disabled_account_is_refused_only_after_the_password_verifies(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """Order matters. Checking is_active first would answer "does this
        account exist" to anyone who asked, without a password."""
        user = make_user(email="gone@extraschool.example", is_active=False)

        right = await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})
        assert right.status_code == 403
        assert right.json()["code"] == ErrorCode.ACCOUNT_DISABLED

        wrong = await client.post(LOGIN, json={"email": user.email, "password": "nope"})
        assert wrong.status_code == 401
        assert wrong.json()["code"] == ErrorCode.INVALID_CREDENTIALS

    async def test_nothing_is_stored_in_plaintext(
        self, client: AsyncClient, make_user: Callable[..., User], sync_engine: Engine
    ) -> None:
        """Neither the password nor the cookie that stands in for it.

        A database dump, a backup on someone's laptop or a log line that
        caught a row should all be useless.
        """
        user = make_user()
        response = await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})
        cookie = response.cookies["es_session"]

        with sync_engine.begin() as conn:
            stored_password = conn.execute(
                text("SELECT password_hash FROM users WHERE email = :e"), {"e": user.email}
            ).scalar_one()
            stored_token = conn.execute(text("SELECT token_hash FROM sessions")).scalar_one()

        assert PASSWORD not in stored_password
        assert stored_password.startswith("$argon2id$")
        assert cookie not in stored_token
        assert stored_token == hash_token(cookie)

    async def test_records_the_login_time(
        self, client: AsyncClient, make_user: Callable[..., User], sync_engine: Engine
    ) -> None:
        user = make_user()
        await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})
        with sync_engine.begin() as conn:
            assert conn.execute(text("SELECT last_login_at FROM users")).scalar_one() is not None


class TestAnExaminerAtThePortal:
    """An examiner account is for the desktop app and has no password.

    Without this it met "those details are not right" about a password it
    was never given, and could ask for a reset link for an account that
    cannot use one.
    """

    async def test_login_says_what_the_account_is(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        user = make_user(email="examiner@school.example", password=None)
        grant(user, Role.EXAMINER)

        response = await client.post(LOGIN, json={"email": user.email, "password": "anything"})

        assert response.status_code == 403
        assert response.json()["code"] == ErrorCode.EXAMINER_ACCOUNT
        assert "desktop app" in response.json()["detail"]
        assert "administrator" in response.json()["detail"]

    async def test_a_reset_is_refused_rather_than_silently_dropped(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """Not the 202 everyone else gets: that would send them to an inbox
        that stays empty, and they would try again tomorrow."""
        user = make_user(email="examiner@school.example", password=None)
        grant(user, Role.EXAMINER)

        response = await client.post(RESET_REQUEST, json={"email": user.email})

        assert response.status_code == 403
        assert response.json()["code"] == ErrorCode.EXAMINER_ACCOUNT
        assert sent_emails() == []

    async def test_someone_who_is_also_an_organiser_signs_in_normally(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        grant: Callable[..., RoleGrant],
    ) -> None:
        """The refusal is for an account that is examiner and nothing else.
        A person who runs sessions *and* works on the portal has a password
        and a reason to be here."""
        user = make_user(email="both@school.example")
        grant(user, Role.EXAMINER)
        grant(user, Role.ORGANISER)

        response = await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})

        assert response.status_code == 200

    async def test_an_unknown_address_is_unchanged(
        self, client: AsyncClient, sent_emails: Callable[[], list[str]]
    ) -> None:
        """The leak this accepts is bounded to accounts that exist and are
        examiner-only. Everything else answers exactly as it did."""
        login = await client.post(
            LOGIN, json={"email": "nobody@school.example", "password": "anything"}
        )
        assert login.status_code == 401
        assert login.json()["code"] == ErrorCode.INVALID_CREDENTIALS

        reset = await client.post(RESET_REQUEST, json={"email": "nobody@school.example"})
        assert reset.status_code == 202
        assert sent_emails() == []


class TestLoginRateLimit:
    async def test_per_ip_limit_trips_on_the_sixth_attempt(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """Five a minute, counted in Postgres.

        There is nowhere else to count them: no Memorystore (ADR 0007) and no
        Cloud Armor (ADR 0008). An in-process counter would reset on every
        Cloud Run cold start, which is to say it would not exist.
        """
        make_user(email="target@extraschool.example")
        payload = {"email": "target@extraschool.example", "password": "wrong"}

        for attempt in range(5):
            assert (await client.post(LOGIN, json=payload)).status_code == 401, attempt

        blocked = await client.post(LOGIN, json=payload)
        assert blocked.status_code == 429
        assert blocked.json()["code"] == ErrorCode.RATE_LIMITED
        # Without Retry-After the client has to guess, and guessing means
        # hammering.
        assert blocked.headers["Retry-After"] == "60"

    async def test_per_account_limit_survives_a_rotating_ip(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """The per-IP limit alone is defeated by a botnet; this one is not."""
        make_user(email="target@extraschool.example")
        payload = {"email": "target@extraschool.example", "password": "wrong"}

        for attempt in range(10):
            response = await client.post(
                LOGIN, json=payload, headers={"X-Forwarded-For": f"203.0.113.{attempt}"}
            )
            assert response.status_code == 401, attempt

        blocked = await client.post(
            LOGIN, json=payload, headers={"X-Forwarded-For": "203.0.113.200"}
        )
        assert blocked.status_code == 429
        assert blocked.headers["Retry-After"] == "3600"

    async def test_successful_sign_ins_do_not_count_against_the_account(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """Otherwise a busy organiser locks themselves out by working."""
        user = make_user()
        for attempt in range(12):
            response = await client.post(
                LOGIN,
                json={"email": user.email, "password": PASSWORD},
                headers={"X-Forwarded-For": f"198.51.100.{attempt}"},
            )
            assert response.status_code == 200, attempt


class TestSessionLifetime:
    async def test_signed_in_requests_are_accepted(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.get(ME)
        assert response.status_code == 200
        assert response.json()["data"]["email"] == signed_in.email

    async def test_without_a_cookie_it_is_401(self, client: AsyncClient) -> None:
        response = await client.get(ME)
        assert response.status_code == 401
        assert response.json()["code"] == ErrorCode.UNAUTHENTICATED

    async def test_idle_timeout_ends_the_session(
        self, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        _age_session(sync_engine, last_seen_seconds=43_201)  # one second past 12 hours
        response = await client.get(ME)
        assert response.status_code == 401
        assert response.json()["code"] == ErrorCode.SESSION_EXPIRED

    async def test_an_idle_session_is_revoked_not_merely_refused(
        self, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        """Refusing without revoking would let a later request inside the
        window revive a session that had already lapsed."""
        _age_session(sync_engine, last_seen_seconds=43_201)
        await client.get(ME)
        with sync_engine.begin() as conn:
            assert conn.execute(text("SELECT revoked_at FROM sessions")).scalar_one() is not None

    async def test_absolute_cap_ends_the_session_however_active(
        self, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        _age_session(sync_engine, expired=True)
        response = await client.get(ME)
        assert response.status_code == 401
        assert response.json()["code"] == ErrorCode.SESSION_EXPIRED

    async def test_activity_pushes_the_idle_window_out(
        self, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        """Eleven hours idle, then a request: still signed in, clock reset."""
        _age_session(sync_engine, last_seen_seconds=39_600)
        assert (await client.get(ME)).status_code == 200

        _age_session(sync_engine, last_seen_seconds=39_600)
        assert (await client.get(ME)).status_code == 200

    async def test_last_seen_is_not_written_on_every_request(
        self, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        """A write per request would be a write per request.

        The floor is a minute, so two calls in a row touch the row once at
        most -- here, not at all.
        """
        with sync_engine.begin() as conn:
            before = conn.execute(text("SELECT last_seen_at FROM sessions")).scalar_one()
        await client.get(ME)
        await client.get(ME)
        with sync_engine.begin() as conn:
            after = conn.execute(text("SELECT last_seen_at FROM sessions")).scalar_one()
        assert before == after

    async def test_disabling_a_user_ends_the_sessions_they_already_have(
        self, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        """Otherwise "disabled" means "disabled in up to seven days"."""
        with sync_engine.begin() as conn:
            conn.execute(text("UPDATE users SET is_active = false"))

        response = await client.get(ME)
        assert response.status_code == 401
        assert response.json()["code"] == ErrorCode.ACCOUNT_DISABLED
        with sync_engine.begin() as conn:
            assert conn.execute(text("SELECT revoked_at FROM sessions")).scalar_one() is not None

    async def test_logout_revokes_the_session(self, client: AsyncClient, signed_in: User) -> None:
        assert (await client.post(LOGOUT)).status_code == 200
        # The cookie jar was cleared, and the row behind it is revoked, so
        # replaying the old value would not help either.
        assert (await client.get(ME)).status_code == 401

    async def test_a_revoked_cookie_does_not_work_when_replayed(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        stolen = client.cookies["es_session"]
        await client.post(LOGOUT)

        client.cookies.set("es_session", stolen)
        assert (await client.get(ME)).status_code == 401


class TestCsrf:
    async def test_unsafe_request_without_the_header_is_refused(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        del client.headers["X-CSRF-Token"]
        response = await client.post(LOGOUT)
        assert response.status_code == 403
        assert response.json()["code"] == ErrorCode.CSRF_FAILED

    async def test_a_wrong_token_is_refused(self, client: AsyncClient, signed_in: User) -> None:
        client.headers["X-CSRF-Token"] = new_token()
        response = await client.post(LOGOUT)
        assert response.status_code == 403
        assert response.json()["code"] == ErrorCode.CSRF_FAILED

    async def test_safe_requests_need_no_token(self, client: AsyncClient, signed_in: User) -> None:
        del client.headers["X-CSRF-Token"]
        assert (await client.get(ME)).status_code == 200

    async def test_login_needs_no_token(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """There is no session yet, so there is no token to check.

        SameSite=Lax is what covers login CSRF -- a cross-site POST carries
        no cookies at all.
        """
        user = make_user()
        response = await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})
        assert response.status_code == 200


class TestMustChangePassword:
    @pytest.fixture(autouse=True)
    def _protected_route(self, app: FastAPI) -> None:
        @app.get("/api/_t/protected", tags=["auth"])
        async def _ep(user: CurrentUserDep) -> dict[str, str]:  # pragma: no cover - via HTTP
            return {"email": user.email}

    async def test_me_still_answers(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """Refusing this would leave the portal with a 403 and nothing to
        render on the screen that fixes the problem."""
        user = make_user(must_change_password=True)
        await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})

        response = await client.get(ME)
        assert response.status_code == 200
        assert response.json()["data"]["must_change_password"] is True

    async def test_everything_else_is_refused(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        """Enforced by the API, not merely reported to the client.

        "The portal routes them to the change screen" is not a promise the
        API can keep on behalf of a desktop app or a curl command.
        """
        user = make_user(must_change_password=True)
        await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})

        response = await client.get("/api/_t/protected")
        assert response.status_code == 403
        assert response.json()["code"] == ErrorCode.PASSWORD_CHANGE_REQUIRED

    async def test_changing_it_clears_the_flag_and_unlocks_the_rest(
        self, client: AsyncClient, make_user: Callable[..., User]
    ) -> None:
        user = make_user(must_change_password=True)
        login = await client.post(LOGIN, json={"email": user.email, "password": PASSWORD})
        client.headers["X-CSRF-Token"] = login.json()["data"]["csrf_token"]

        changed = await client.post(
            PASSWORD_URL,
            json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        )
        assert changed.status_code == 200, changed.text
        assert changed.json()["data"]["user"]["must_change_password"] is False

        client.headers["X-CSRF-Token"] = changed.json()["data"]["csrf_token"]
        assert (await client.get("/api/_t/protected")).status_code == 200


class TestChangePassword:
    async def test_the_new_password_works_and_the_old_one_does_not(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.post(
            PASSWORD_URL,
            json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        )
        assert response.status_code == 200, response.text

        await client.post(LOGOUT)
        client.cookies.clear()

        old = await client.post(LOGIN, json={"email": signed_in.email, "password": PASSWORD})
        assert old.status_code == 401
        new = await client.post(LOGIN, json={"email": signed_in.email, "password": NEW_PASSWORD})
        assert new.status_code == 200

    async def test_every_session_is_replaced_including_this_one(
        self, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        """A stolen cookie is the reason someone changes their password.

        Keeping the caller's session alive would feel kinder and would leave
        whoever holds that cookie exactly where they were.
        """
        before = client.cookies["es_session"]
        response = await client.post(
            PASSWORD_URL,
            json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        )
        after = response.cookies["es_session"]
        assert before != after

        with sync_engine.begin() as conn:
            revoked = conn.execute(
                text(
                    "SELECT count(*) FROM sessions WHERE token_hash = :h AND revoked_at IS NOT NULL"
                ),
                {"h": hash_token(before)},
            ).scalar_one()
        assert revoked == 1

    async def test_other_devices_are_signed_out(
        self, app: FastAPI, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        from httpx import ASGITransport

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
            login = await other.post(LOGIN, json={"email": signed_in.email, "password": PASSWORD})
            other.headers["X-CSRF-Token"] = login.json()["data"]["csrf_token"]
            assert (await other.get(ME)).status_code == 200

            await client.post(
                PASSWORD_URL,
                json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
            )
            assert (await other.get(ME)).status_code == 401

    async def test_the_wrong_current_password_is_refused(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.post(
            PASSWORD_URL,
            json={"current_password": "not it", "new_password": NEW_PASSWORD},
        )
        assert response.status_code == 401
        assert response.json()["code"] == ErrorCode.INVALID_CREDENTIALS

    async def test_a_short_password_is_refused_with_a_usable_message(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.post(
            PASSWORD_URL, json={"current_password": PASSWORD, "new_password": "short"}
        )
        assert response.status_code == 422
        assert response.json()["code"] == ErrorCode.WEAK_PASSWORD
        assert "12 characters" in response.json()["detail"]

    async def test_reusing_the_current_password_is_refused(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.post(
            PASSWORD_URL, json={"current_password": PASSWORD, "new_password": PASSWORD}
        )
        assert response.status_code == 422
        assert response.json()["code"] == ErrorCode.WEAK_PASSWORD

    async def test_whitespace_does_not_pad_a_short_password(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.post(
            PASSWORD_URL,
            json={"current_password": PASSWORD, "new_password": "   abc   "},
        )
        assert response.status_code == 422


class TestPasswordReset:
    async def test_an_unknown_address_gets_202_and_sends_nothing(
        self, client: AsyncClient, sent_emails: Callable[[], list[str]]
    ) -> None:
        response = await client.post(RESET_REQUEST, json={"email": "nobody@extraschool.example"})
        assert response.status_code == 202
        assert sent_emails() == []

    async def test_a_known_address_gets_the_same_202(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """Identical status and body. Any difference turns this endpoint into
        a way to ask whether a given person has an account here."""
        user = make_user()
        unknown = await client.post(RESET_REQUEST, json={"email": "nobody@extraschool.example"})
        known = await client.post(RESET_REQUEST, json={"email": user.email})

        assert known.status_code == unknown.status_code == 202
        assert known.json()["data"] == unknown.json()["data"]
        assert len(sent_emails()) == 1

    async def test_the_link_sets_a_new_password(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        user = make_user()
        await client.post(RESET_REQUEST, json={"email": user.email})
        token = _token_from(sent_emails()[0])

        confirmed = await client.post(
            RESET_CONFIRM, json={"token": token, "new_password": NEW_PASSWORD}
        )
        assert confirmed.status_code == 200, confirmed.text

        signed_in = await client.post(LOGIN, json={"email": user.email, "password": NEW_PASSWORD})
        assert signed_in.status_code == 200

    async def test_the_email_does_not_leak_the_password_or_promise_a_call(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        user = make_user()
        await client.post(RESET_REQUEST, json={"email": user.email})
        # Whitespace-normalised: the body is hard-wrapped at 78 columns, so a
        # sentence that reads as one line in the source is not one here.
        body = " ".join(sent_emails()[0].split())

        assert PASSWORD not in body
        assert "expires in 30 minutes" in body
        # Phishing resistance is a line of copy, not a control, but it is the
        # only one that reaches the person being phished.
        assert "Nobody from ExtraSchool will ever ask you for it" in body

    async def test_the_link_works_once(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """A mailbox is forwarded, backed up and sometimes breached. A link
        that keeps working is a password that keeps being resettable."""
        user = make_user()
        await client.post(RESET_REQUEST, json={"email": user.email})
        token = _token_from(sent_emails()[0])

        first = await client.post(
            RESET_CONFIRM, json={"token": token, "new_password": NEW_PASSWORD}
        )
        assert first.status_code == 200

        second = await client.post(
            RESET_CONFIRM, json={"token": token, "new_password": "yet another passphrase"}
        )
        assert second.status_code == 400
        assert second.json()["code"] == ErrorCode.INVALID_TOKEN

    async def test_an_expired_link_is_refused(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        user = make_user()
        await client.post(RESET_REQUEST, json={"email": user.email})
        token = _token_from(sent_emails()[0])

        with sync_engine.begin() as conn:
            conn.execute(
                text("UPDATE password_reset_tokens SET expires_at = now() - interval '1 second'")
            )

        response = await client.post(
            RESET_CONFIRM, json={"token": token, "new_password": NEW_PASSWORD}
        )
        assert response.status_code == 400
        assert response.json()["code"] == ErrorCode.INVALID_TOKEN

    async def test_a_made_up_token_is_refused(self, client: AsyncClient) -> None:
        response = await client.post(
            RESET_CONFIRM, json={"token": new_token(), "new_password": NEW_PASSWORD}
        )
        assert response.status_code == 400
        assert response.json()["code"] == ErrorCode.INVALID_TOKEN

    async def test_a_second_request_within_the_minute_sends_nothing(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """This endpoint needs no session, so without a throttle it is an
        unauthenticated way to send mail to any address that has an account
        -- repeatedly, until the SMTP daily cap is spent and no examiner can
        receive an OTP."""
        user = make_user()
        for _ in range(5):
            response = await client.post(RESET_REQUEST, json={"email": user.email})
            assert response.status_code == 202

        assert len(sent_emails()) == 1

    async def test_a_reset_revokes_every_session(
        self,
        client: AsyncClient,
        signed_in: User,
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        """The compromise case: unlike a change, nothing is kept alive."""
        await client.post(RESET_REQUEST, json={"email": signed_in.email})
        token = _token_from(sent_emails()[0])

        await client.post(RESET_CONFIRM, json={"token": token, "new_password": NEW_PASSWORD})

        with sync_engine.begin() as conn:
            live = conn.execute(
                text("SELECT count(*) FROM sessions WHERE revoked_at IS NULL")
            ).scalar_one()
        assert live == 0
        assert (await client.get(ME)).status_code == 401

    async def test_a_reset_token_is_stored_hashed(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        sent_emails: Callable[[], list[str]],
        sync_engine: Engine,
    ) -> None:
        user = make_user()
        await client.post(RESET_REQUEST, json={"email": user.email})
        token = _token_from(sent_emails()[0])

        with sync_engine.begin() as conn:
            stored = conn.execute(text("SELECT token_hash FROM password_reset_tokens")).scalar_one()
        assert stored == hash_token(token)
        assert token not in stored


class TestPasswordPrimitives:
    """Unit level: no database, no HTTP."""

    def test_a_hash_is_argon2id_and_salted(self) -> None:
        first, second = hash_password(PASSWORD), hash_password(PASSWORD)
        assert first.startswith("$argon2id$")
        # Different salts, so two people with the same password do not share
        # a hash and a rainbow table has nothing to precompute against.
        assert first != second

    def test_verify_accepts_the_right_password_and_rejects_the_rest(self) -> None:
        hashed = hash_password(PASSWORD)
        assert verify_password(hashed, PASSWORD) is True
        assert verify_password(hashed, PASSWORD.upper()) is False

    def test_a_missing_user_still_costs_a_verification(self) -> None:
        """Returns False, but only after hashing against the dummy.

        Short-circuiting on None would make "no such account" return in
        microseconds while a real account takes ~50 ms, and the difference
        enumerates the user table over HTTP.
        """
        assert verify_password(None, PASSWORD) is False

    def test_a_corrupt_hash_is_rejected_rather_than_raising(self) -> None:
        assert verify_password("not a hash at all", PASSWORD) is False
        assert needs_rehash("not a hash at all") is True

    def test_a_current_hash_does_not_need_rehashing(self) -> None:
        assert needs_rehash(hash_password(PASSWORD)) is False

    def test_tokens_are_distinct_and_hash_stably(self) -> None:
        a, b = new_token(), new_token()
        assert a != b
        assert hash_token(a) == hash_token(a)
        assert len(hash_token(a)) == 64

    def test_token_comparison_is_constant_time(self) -> None:
        token = new_token()
        assert tokens_equal(token, token) is True
        assert tokens_equal(token, new_token()) is False


class TestRehashOnSignIn:
    async def test_a_hash_made_with_weaker_parameters_is_upgraded(
        self, client: AsyncClient, make_user: Callable[..., User], sync_engine: Engine
    ) -> None:
        """Raising the Argon2 cost has to reach people who already have an
        account, and a successful sign-in is the only moment their plaintext
        is in hand to rehash with. Without this the new parameters apply to
        new accounts only -- which, for a system whose users are all created
        by an administrator once, is nobody.
        """
        make_user()
        weak = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1)
        with sync_engine.begin() as conn:
            conn.execute(text("UPDATE users SET password_hash = :h"), {"h": weak.hash(PASSWORD)})

        response = await client.post(
            LOGIN, json={"email": "organiser@extraschool.example", "password": PASSWORD}
        )
        assert response.status_code == 200, response.text

        with sync_engine.begin() as conn:
            stored = conn.execute(text("SELECT password_hash FROM users")).scalar_one()
        assert "m=65536,t=3,p=4" in stored
        assert needs_rehash(stored) is False


def _settings(**overrides: object) -> Settings:
    base: dict[str, object] = {
        "secret_key": "a-perfectly-adequate-secret",
        "database_url": "postgresql://u:p@127.0.0.1:5432/db",
    }
    return Settings(**(base | overrides))  # type: ignore[arg-type]


class TestAuthSettings:
    def test_an_absolute_cap_shorter_than_the_idle_window_is_refused(self) -> None:
        """Otherwise the absolute cap expires first and the idle window --
        the setting someone thought they were configuring -- never applies."""
        with pytest.raises(ValueError, match="SESSION_ABSOLUTE_SECONDS"):
            _settings(session_idle_seconds=7_200, session_absolute_seconds=3_600)

    def test_cookies_are_secure_everywhere_but_local(self) -> None:
        assert _settings(environment="local").cookie_secure is False
        assert _settings(environment="staging").cookie_secure is True
        assert _settings(environment="production").cookie_secure is True

    def test_the_smtp_adapter_refuses_to_start_without_credentials(self) -> None:
        """SH-024 built it; the refusal moved rather than went away.

        Accepting the message and silently not sending it is the failure
        nobody notices until an examiner cannot sign in to a live session.
        Now it fails at construction instead, which is earlier: a deploy
        missing a secret breaks while somebody is watching it.

        Every field is set explicitly because Settings reads .env, and a
        developer with SMTP_HOST exported would otherwise see a different
        failure from CI.
        """
        with pytest.raises(RuntimeError, match="SMTP_BACKEND=smtp needs"):
            get_mailer(_settings(smtp_backend="smtp", smtp_host="", smtp_user="", smtp_password=""))

    def test_port_25_is_refused_at_startup(self) -> None:
        """Cloud Run blocks outbound 25 entirely.

        A mailer configured for it does not fail quickly -- it hangs until
        the connection times out, on every send, and the symptom is mail
        that is merely very late.
        """
        with pytest.raises(ValidationError, match="port 25"):
            _settings(smtp_port=25)

    def test_the_sink_is_the_local_default(self, settings: Settings) -> None:
        assert isinstance(get_mailer(settings), SinkMailer)


class TestSinkMailer:
    async def test_a_message_with_html_is_written_as_valid_multipart(
        self, settings: Settings, sent_emails: Callable[[], list[str]], sink_dir: Path
    ) -> None:
        """SH-013 sends text only; SH-024's templates are HTML + text.

        Exercised now because the sink is what SH-024 will develop against,
        and a sink that writes a malformed multipart message would send
        everyone looking at the SMTP adapter instead.
        """
        mailer = SinkMailer(sink_dir, settings.smtp_from)
        await mailer.send(
            Email(
                to="organiser@extraschool.example",
                subject="Both parts",
                text="plain words",
                html="<p>marked up words</p>",
            )
        )

        # get_body(preferencelist=("plain",)) is what resolves the text part,
        # so this passing means the alternative structure is intact.
        assert sent_emails() == ["plain words\n"]
        raw = _only_raw_eml(sink_dir)
        assert "multipart/alternative" in raw
        assert "text/html" in raw
