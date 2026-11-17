"""Word sync and session upload (PT-042).

The server half of `apps/examiner/src/main/api/sync-contract.ts`. These
assert the parts the desktop client depends on and cannot discover for
itself: that a withdrawal is announced rather than implied, that
`server_version` is the page's maximum and not the table's, and that an
upload retried after a timeout updates its row instead of recording the same
child twice.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.exam_session import ExamSession, ExamSessionWord
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.models.word import Word
from extraschool_api.security.permissions import Role

BASE = "/api/examiner"
DEVICE = {"id": "device-sync", "name": "DESKTOP-HALL", "platform": "Windows 10.0.26200"}


@pytest.fixture
def make_word(sync_engine: Engine) -> Callable[..., Word]:
    def _make(
        word: str,
        *,
        level: int = 1,
        scope: str = "state",
        class_number: int | None = None,
        deleted: bool = False,
    ) -> Word:
        with SyncSession(sync_engine) as session:
            row = Word(
                word=word,
                level=level,
                scope=scope,
                class_number=class_number,
                deleted_at=datetime.now(UTC) if deleted else None,
            )
            session.add(row)
            session.commit()
            session.refresh(row)
            session.expunge(row)
            return row

    return _make


@pytest.fixture
async def token(
    client: AsyncClient,
    make_user: Callable[..., User],
    grant: Callable[..., RoleGrant],
    sent_emails: Callable[[], list[str]],
) -> str:
    """A signed-in examiner's access token."""
    import re

    user = make_user(email="sync@school.example", name="A Examiner", password=None)
    grant(user, Role.EXAMINER)

    await client.post("/api/auth/examiner/otp/request", json={"email": user.email})
    code = ""
    for body in reversed(sent_emails()):
        found = re.search(r"\b(\d{6})\b", body)
        if found:
            code = found.group(1)
            break

    response = await client.post(
        "/api/auth/examiner/otp/verify",
        json={"email": user.email, "code": code, "device": DEVICE},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]["access_token"]


def auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


class TestTheGate:
    async def test_the_delta_needs_a_token(self, client: AsyncClient) -> None:
        assert (await client.get(f"{BASE}/sync")).status_code == 401

    async def test_the_status_needs_a_token(self, client: AsyncClient) -> None:
        assert (await client.get(f"{BASE}/sync/status")).status_code == 401

    async def test_an_upload_needs_a_token(self, client: AsyncClient) -> None:
        assert (await client.post(f"{BASE}/sessions", json={})).status_code == 401


class TestTheDelta:
    async def test_from_zero_it_sends_everything(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word]
    ) -> None:
        make_word("atlas")
        make_word("beacon")

        response = await client.get(f"{BASE}/sync", params={"since": 0}, headers=auth(token))

        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert {w["word"] for w in data["words"]} == {"atlas", "beacon"}
        assert data["deleted"] == []
        assert data["has_more"] is False

    async def test_a_withdrawal_is_announced_not_implied(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word]
    ) -> None:
        """The reason the delta is driven by `version` and not by a timestamp.

        A laptop already holding a word would never learn it had been
        withdrawn if the sync simply stopped mentioning it.
        """
        gone = make_word("obsolete", deleted=True)

        response = await client.get(f"{BASE}/sync", params={"since": 0}, headers=auth(token))

        data = response.json()["data"]
        assert data["words"] == []
        assert data["deleted"] == [str(gone.id)]

    async def test_since_skips_what_the_laptop_already_has(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word]
    ) -> None:
        first = make_word("atlas")
        make_word("beacon")

        response = await client.get(
            f"{BASE}/sync", params={"since": first.version}, headers=auth(token)
        )

        data = response.json()["data"]
        assert [w["word"] for w in data["words"]] == ["beacon"]

    async def test_server_version_is_the_pages_maximum_not_the_tables(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word]
    ) -> None:
        """What makes paging work.

        A client that stored the table's maximum after page one would ask for
        everything after it next time and skip every remaining page.
        """
        make_word("one")
        second = make_word("two")
        make_word("three")

        response = await client.get(
            f"{BASE}/sync", params={"since": 0, "limit": 2}, headers=auth(token)
        )

        data = response.json()["data"]
        assert data["has_more"] is True
        assert data["server_version"] == second.version

    async def test_an_empty_delta_keeps_the_version_the_client_sent(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word]
    ) -> None:
        """Otherwise an idle laptop would rewind to 0 and resync everything."""
        word = make_word("atlas")

        response = await client.get(
            f"{BASE}/sync", params={"since": word.version}, headers=auth(token)
        )

        data = response.json()["data"]
        assert data["words"] == []
        assert data["server_version"] == word.version

    async def test_it_carries_the_class(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word]
    ) -> None:
        make_word("atlas", class_number=4)
        make_word("legacy")

        response = await client.get(f"{BASE}/sync", params={"since": 0}, headers=auth(token))

        by_word = {w["word"]: w for w in response.json()["data"]["words"]}
        assert by_word["atlas"]["class_number"] == 4
        # Added before classes existed. Null, not guessed.
        assert by_word["legacy"]["class_number"] is None


class TestTheStatusPoll:
    async def test_it_counts_what_is_waiting(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word]
    ) -> None:
        make_word("atlas")
        second = make_word("beacon")

        response = await client.get(f"{BASE}/sync/status", params={"since": 0}, headers=auth(token))

        # Not a literal version: the sequence backing `words.version` is
        # global and does not rewind between tests, so the assertion has to
        # be about the row rather than about a number.
        assert response.json()["data"] == {
            "has_updates": True,
            "pending": 2,
            "server_version": second.version,
        }

    async def test_an_up_to_date_laptop_is_told_there_is_nothing(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word]
    ) -> None:
        word = make_word("atlas")

        response = await client.get(
            f"{BASE}/sync/status", params={"since": word.version}, headers=auth(token)
        )

        data = response.json()["data"]
        assert data["has_updates"] is False
        assert data["pending"] == 0

    async def test_an_empty_list_does_not_divide_by_nothing(
        self, client: AsyncClient, token: str
    ) -> None:
        response = await client.get(f"{BASE}/sync/status", params={"since": 0}, headers=auth(token))

        assert response.json()["data"]["server_version"] == 0


def _session_payload(**overrides: object) -> dict:
    started = datetime(2026, 11, 13, 10, 0, tzinfo=UTC)
    return {
        "id": str(uuid.uuid4()),
        "scope": "state",
        "started_level": 1,
        "started_at": started.isoformat(),
        "ended_at": (started + timedelta(minutes=12)).isoformat(),
        "device_id": DEVICE["id"],
        "words": [
            {
                "seq": 0,
                "word_id": None,
                "word": "JUPITER",
                "level": 1,
                "plays": 2,
                "asked_at": (started + timedelta(minutes=1)).isoformat(),
            }
        ],
        **overrides,
    }


class TestUploadingASession:
    async def test_it_records_the_session_and_its_words(
        self, client: AsyncClient, token: str, sync_engine: Engine
    ) -> None:
        payload = _session_payload()

        response = await client.post(f"{BASE}/sessions", json=payload, headers=auth(token))

        assert response.status_code == 200, response.text
        assert response.json()["data"] == {"id": payload["id"], "created": True}
        with SyncSession(sync_engine) as db:
            stored = db.get(ExamSession, uuid.UUID(payload["id"]))
            assert stored is not None
            words = db.query(ExamSessionWord).filter_by(session_id=stored.id).all()
        assert [w.word for w in words] == ["JUPITER"]

    async def test_a_retry_updates_rather_than_duplicating(
        self, client: AsyncClient, token: str, sync_engine: Engine
    ) -> None:
        """The whole of the idempotency requirement.

        A response lost to a timeout is retried by the laptop. Recording the
        same child twice is the failure this endpoint exists to prevent.
        """
        payload = _session_payload()

        first = await client.post(f"{BASE}/sessions", json=payload, headers=auth(token))
        second = await client.post(f"{BASE}/sessions", json=payload, headers=auth(token))

        assert first.json()["data"]["created"] is True
        assert second.status_code == 200, second.text
        assert second.json()["data"]["created"] is False
        with SyncSession(sync_engine) as db:
            assert db.query(ExamSession).count() == 1
            assert db.query(ExamSessionWord).count() == 1

    async def test_a_retry_carrying_more_words_replaces_the_list(
        self, client: AsyncClient, token: str, sync_engine: Engine
    ) -> None:
        """A session that ended after the first upload attempt was sent."""
        payload = _session_payload()
        await client.post(f"{BASE}/sessions", json=payload, headers=auth(token))

        longer = dict(payload)
        longer["words"] = [
            *payload["words"],
            {
                "seq": 1,
                "word_id": None,
                "word": "FRIEND",
                "level": 1,
                "plays": 0,
                "asked_at": "2026-11-13T10:05:00+00:00",
            },
        ]
        response = await client.post(f"{BASE}/sessions", json=longer, headers=auth(token))

        assert response.status_code == 200, response.text
        with SyncSession(sync_engine) as db:
            words = db.query(ExamSessionWord).all()
        assert sorted(w.seq for w in words) == [0, 1]

    async def test_a_session_that_ends_before_it_starts_is_rejected(
        self, client: AsyncClient, token: str
    ) -> None:
        payload = _session_payload(
            started_at="2026-11-13T10:00:00+00:00", ended_at="2026-11-13T09:00:00+00:00"
        )

        response = await client.post(f"{BASE}/sessions", json=payload, headers=auth(token))

        assert response.status_code == 422
        assert response.json()["code"] == "session_rejected"

    async def test_two_words_in_one_position_are_rejected(
        self, client: AsyncClient, token: str
    ) -> None:
        """Caught before the database, so the client gets a reason."""
        payload = _session_payload()
        payload["words"] = [
            payload["words"][0],
            {**payload["words"][0], "word": "FRIEND"},
        ]

        response = await client.post(f"{BASE}/sessions", json=payload, headers=auth(token))

        assert response.status_code == 422
        assert response.json()["code"] == "session_rejected"

    async def test_the_asked_word_is_kept_even_if_the_list_changes(
        self, client: AsyncClient, token: str, make_word: Callable[..., Word], sync_engine: Engine
    ) -> None:
        """A transcript records what was asked, not what the row says today."""
        word = make_word("recieve")
        payload = _session_payload()
        payload["words"] = [{**payload["words"][0], "word_id": str(word.id), "word": "recieve"}]
        await client.post(f"{BASE}/sessions", json=payload, headers=auth(token))

        with SyncSession(sync_engine) as db:
            row = db.query(Word).filter_by(id=word.id).one()
            row.word = "receive"
            db.commit()
            stored = db.query(ExamSessionWord).one()

        assert stored.word == "recieve"
