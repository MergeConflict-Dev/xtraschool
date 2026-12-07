"""Which Spell Bee scopes an examiner may run.

The rule this exists to protect is that **at least one scope is always on**.
An empty list is not a configuration, it is every examiner in the country
unable to start a session, and the only thing standing between the two is
this endpoint -- the checkbox in the portal disables itself, which stops a
person but not a request.

The second thing it protects is that the desktop app can actually read it.
`signed_in_as(Role.EXAMINER)` signs in through the **portal**, with a
session cookie, which is not how a laptop authenticates -- so a test built
on it passes while every real examiner gets 401 and a setup screen saying
the portal could not be reached. That happened. `TestTheDesktopApp` below
signs in the way the app does, with a bearer token.
"""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable

import pytest
from httpx import AsyncClient
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.audit import AuditLine
from extraschool_api.models.setting import SPELLBEE_SCOPES_KEY, AppSetting
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

SignIn = Callable[..., Awaitable[User]]

URL = "/api/settings/spellbee"
#: The desktop app's door onto the same value, under /examiner with the
#: rest of what a laptop calls.
EXAMINER_URL = "/api/examiner/settings"

DEVICE = {"id": "device-settings", "name": "DESKTOP-HALL", "platform": "Windows 10.0.26200"}


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _scopes(response) -> list[str]:
    return response.json()["data"]["scopes"]


@pytest.mark.asyncio
async def test_both_scopes_until_somebody_decides(
    client: AsyncClient, signed_in_as: SignIn
) -> None:
    # The absent row has to mean unrestricted: a fresh environment and a
    # database restored without this table both land here, and the safe
    # answer is what the app did before the setting existed.
    await signed_in_as(Role.ADMIN)

    response = await client.get(URL)

    assert response.status_code == 200, response.text
    assert _scopes(response) == ["state", "national"]


@pytest.mark.asyncio
async def test_an_admin_turns_one_off(client: AsyncClient, signed_in_as: SignIn) -> None:
    await signed_in_as(Role.ADMIN)

    saved = await client.put(URL, json={"scopes": ["state"]})

    assert saved.status_code == 200, saved.text
    assert _scopes(saved) == ["state"]
    assert _scopes(await client.get(URL)) == ["state"]


@pytest.mark.asyncio
async def test_the_order_is_ours_not_the_caller_s(
    client: AsyncClient, signed_in_as: SignIn
) -> None:
    # So the portal and the examiner list the two the same way round
    # however they happened to be saved.
    await signed_in_as(Role.ADMIN)

    saved = await client.put(URL, json={"scopes": ["national", "state"]})

    assert _scopes(saved) == ["state", "national"]


@pytest.mark.asyncio
async def test_an_empty_list_is_refused(client: AsyncClient, signed_in_as: SignIn) -> None:
    # The whole point. Saving none would leave every examiner unable to
    # start a session, and nothing in the desktop app would explain why.
    await signed_in_as(Role.ADMIN)
    await client.put(URL, json={"scopes": ["state"]})

    refused = await client.put(URL, json={"scopes": []})

    assert refused.status_code == 422, refused.text
    # And the last good value is untouched.
    assert _scopes(await client.get(URL)) == ["state"]


@pytest.mark.asyncio
async def test_a_scope_that_is_not_one_is_refused(
    client: AsyncClient, signed_in_as: SignIn
) -> None:
    await signed_in_as(Role.ADMIN)

    refused = await client.put(URL, json={"scopes": ["district"]})

    assert refused.status_code == 422, refused.text


@pytest.mark.asyncio
async def test_duplicates_collapse(client: AsyncClient, signed_in_as: SignIn) -> None:
    await signed_in_as(Role.ADMIN)

    saved = await client.put(URL, json={"scopes": ["state", "state"]})

    assert _scopes(saved) == ["state"]


@pytest.mark.asyncio
async def test_an_organiser_may_not_change_it(client: AsyncClient, signed_in_as: SignIn) -> None:
    # An Organiser owns the word list and the examiner accounts. Deciding
    # which contests happen at all is the platform's, not a contest's.
    await signed_in_as(Role.ORGANISER)

    refused = await client.put(URL, json={"scopes": ["state"]})

    assert refused.status_code == 403, refused.text


@pytest.mark.asyncio
async def test_an_organiser_may_still_read_it(client: AsyncClient, signed_in_as: SignIn) -> None:
    # The Configure panel is on the Spell Bee screen, which they can see.
    await signed_in_as(Role.ORGANISER)

    assert (await client.get(URL)).status_code == 200


@pytest.mark.asyncio
async def test_an_examiner_on_a_cookie_may_not_change_it(
    client: AsyncClient, signed_in_as: SignIn
) -> None:
    # The account lives on a laptop carried to a school hall.
    await signed_in_as(Role.EXAMINER)

    refused = await client.put(URL, json={"scopes": ["state"]})

    assert refused.status_code == 403, refused.text


@pytest.mark.asyncio
async def test_a_signed_out_caller_gets_nothing(client: AsyncClient) -> None:
    assert (await client.get(URL)).status_code == 401


@pytest.mark.asyncio
async def test_a_nonsense_row_reads_as_both(
    client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
) -> None:
    # A row can outlive the code that wrote it, and a database can be edited
    # by hand. An unreadable value must not stop every examiner working --
    # it reads as "no decision made", which is both.
    await signed_in_as(Role.ADMIN)
    with SyncSession(sync_engine) as session:
        session.add(AppSetting(key=SPELLBEE_SCOPES_KEY, value={"state": True}))
        session.commit()

    assert _scopes(await client.get(URL)) == ["state", "national"]


@pytest.mark.asyncio
async def test_saving_twice_keeps_one_row(
    client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
) -> None:
    # Upserted rather than read-then-write: two admins saving at once would
    # otherwise race between the SELECT and the INSERT.
    await signed_in_as(Role.ADMIN)
    await client.put(URL, json={"scopes": ["state"]})
    await client.put(URL, json={"scopes": ["national"]})

    with SyncSession(sync_engine) as session:
        rows = session.scalars(
            select(AppSetting).where(AppSetting.key == SPELLBEE_SCOPES_KEY)
        ).all()

    assert len(rows) == 1
    assert rows[0].value == ["national"]


@pytest.mark.asyncio
async def test_the_change_is_audited(
    client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
) -> None:
    # "Who turned National off?" is the question asked the moment somebody
    # notices, and the answer should not be "nobody knows".
    admin = await signed_in_as(Role.ADMIN)

    await client.put(URL, json={"scopes": ["state"]})

    with SyncSession(sync_engine) as session:
        lines = session.scalars(
            select(AuditLine).where(AuditLine.action == "spellbee.scopes_changed")
        ).all()

    assert len(lines) == 1
    assert lines[0].actor_id == admin.id
    assert lines[0].detail["before"] == ["state", "national"]
    assert lines[0].detail["after"] == ["state"]


@pytest.mark.asyncio
async def test_saving_the_same_thing_writes_no_line(
    client: AsyncClient, signed_in_as: SignIn, sync_engine: Engine
) -> None:
    # A line per press of Save is how an audit log becomes unreadable.
    await signed_in_as(Role.ADMIN)
    await client.put(URL, json={"scopes": ["state"]})
    await client.put(URL, json={"scopes": ["state"]})

    with SyncSession(sync_engine) as session:
        lines = session.scalars(
            select(AuditLine).where(AuditLine.action == "spellbee.scopes_changed")
        ).all()

    assert len(lines) == 1


class TestTheDesktopApp:
    """The laptop's own door, with the laptop's own credential.

    Every test above this signs in through the portal, which sets a session
    cookie. The desktop app has no cookie -- it holds a bearer token from
    `/auth/examiner/otp/verify` -- so none of them says anything about
    whether an examiner can read this. The first version of the endpoint
    passed all of them and answered 401 to every real laptop.
    """

    @pytest.fixture
    async def token(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        grant: Callable[..., object],
        sent_emails: Callable[[], list[str]],
    ) -> str:
        """A signed-in examiner's access token, the long way round.

        Through the real OTP flow rather than by minting a row: the point
        of these tests is that what the app does works, and what the app
        does starts at the sign-in screen.
        """
        user = make_user(email="hall@school.example", name="An Examiner", password=None)
        grant(user, Role.EXAMINER)

        await client.post("/api/auth/examiner/otp/request", json={"email": user.email})
        code = ""
        for body in reversed(sent_emails()):
            found = re.search(r"\b(\d{6})\b", body)
            if found:
                code = found.group(1)
                break

        verified = await client.post(
            "/api/auth/examiner/otp/verify",
            json={"email": user.email, "code": code, "device": DEVICE},
        )
        assert verified.status_code == 200, verified.text
        return str(verified.json()["data"]["access_token"])

    @pytest.mark.asyncio
    async def test_reads_it_with_its_bearer_token(self, client: AsyncClient, token: str) -> None:
        response = await client.get(EXAMINER_URL, headers=_auth(token))

        assert response.status_code == 200, response.text
        assert _scopes(response) == ["state", "national"]

    @pytest.mark.asyncio
    async def test_sees_what_the_portal_saved(
        self, client: AsyncClient, token: str, signed_in_as: SignIn
    ) -> None:
        # The whole feature in one test: an admin turns National off in the
        # portal, and the next laptop to ask is told.
        await signed_in_as(Role.ADMIN)
        await client.put(URL, json={"scopes": ["state"]})

        response = await client.get(EXAMINER_URL, headers=_auth(token))

        assert _scopes(response) == ["state"]

    @pytest.mark.asyncio
    async def test_a_laptop_with_no_token_gets_nothing(self, client: AsyncClient) -> None:
        assert (await client.get(EXAMINER_URL)).status_code == 401

    @pytest.mark.asyncio
    async def test_a_made_up_token_gets_nothing(self, client: AsyncClient) -> None:
        # Not merely "a header is present": the token is resolved.
        assert (await client.get(EXAMINER_URL, headers=_auth("not-a-token"))).status_code == 401

    @pytest.mark.asyncio
    async def test_it_cannot_change_the_setting(self, client: AsyncClient, token: str) -> None:
        # There is no write door under /examiner, and the portal's refuses
        # a bearer token because it is looking for a cookie.
        refused = await client.put(URL, json={"scopes": ["state"]}, headers=_auth(token))

        assert refused.status_code in (401, 403, 405), refused.text
        assert _scopes(await client.get(EXAMINER_URL, headers=_auth(token))) == [
            "state",
            "national",
        ]
