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
from types import SimpleNamespace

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
        audio_key: str | None = None,
    ) -> Word:
        with SyncSession(sync_engine) as session:
            row = Word(
                word=word,
                level=level,
                scope=scope,
                class_number=class_number,
                deleted_at=datetime.now(UTC) if deleted else None,
                audio_key=audio_key,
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


# ------------------------------------------------- signing a page of audio


class TestSigningAPageOfRecordings:
    """Why `sign_page` exists at all.

    Signing is a round trip to IAM -- there is no private key, by ADR 0004
    -- and this endpoint used to make one per word, in a list
    comprehension, on the event loop. The day the Indian voice was switched
    on, a page of 480 recordings took about fifty seconds. The laptop gives
    up at twenty and tells the examiner "no connection", so the first sync
    after release failed everywhere and said nothing true about why.
    """

    def test_it_signs_them_at_the_same_time(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """The whole point: concurrent, not one after another.

        Each fake signature sleeps, so signing serially would take
        `keys x delay`. The assertion is that it takes far less, which is
        only possible if several are in flight at once.
        """
        import time

        from extraschool_api.routers import examiner_sync as router

        delay = 0.05
        keys = [f"audio/{n}.mp3" for n in range(32)]

        class SlowStore:
            def download_url(self, key: str, *, download_as: str | None = None):
                time.sleep(delay)
                return SimpleNamespace(url=f"https://signed.test/{key}", expires_in=900)

        monkeypatch.setattr(router, "_store", lambda: SlowStore())

        started = time.monotonic()
        signed = router.sign_page(keys)
        took = time.monotonic() - started

        assert len(signed) == len(keys)
        assert signed[keys[0]] == f"https://signed.test/{keys[0]}"
        serial = len(keys) * delay
        # Generous: 16 at a time over 32 keys is two rounds, so about
        # 0.1s against 1.6s. Anything near serial means they queued.
        assert took < serial / 4, f"signed serially: {took:.2f}s against {serial:.2f}s serial"

    def test_one_bad_key_does_not_lose_the_others(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """A sync that fails is a contest that cannot run.

        The word without a URL is still asked -- in the British voice --
        which is the reason both voices are kept.
        """
        from extraschool_api.routers import examiner_sync as router

        class PickyStore:
            def download_url(self, key: str, *, download_as: str | None = None):
                if key == "audio/bad.mp3":
                    raise RuntimeError("no such object")
                return SimpleNamespace(url=f"https://signed.test/{key}", expires_in=900)

        monkeypatch.setattr(router, "_store", lambda: PickyStore())

        signed = router.sign_page(["audio/good.mp3", "audio/bad.mp3", "audio/also-good.mp3"])

        assert set(signed) == {"audio/good.mp3", "audio/also-good.mp3"}

    def test_no_bucket_is_not_an_error(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Every environment, until the second voice is switched on."""
        from extraschool_api.routers import examiner_sync as router

        def no_store():
            raise RuntimeError("GCS_BUCKET is not set")

        monkeypatch.setattr(router, "_store", no_store)

        assert router.sign_page(["audio/a.mp3"]) == {}

    def test_nothing_to_sign_asks_for_nothing(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """A page of words with no recordings must not build a client."""
        from extraschool_api.routers import examiner_sync as router

        def explode():
            raise AssertionError("built a store for an empty page")

        monkeypatch.setattr(router, "_store", explode)

        assert router.sign_page([]) == {}


class TestHowBigAPageIs:
    """A page costs what it signs, not what it counts.

    Five hundred plain words answer in 30ms. Five hundred carrying
    recordings took fifty seconds, because each URL is signed by a round
    trip to IAM -- and the laptop gives up at twenty and says "no
    connection", which is how this was found rather than by reading it.
    """

    async def test_a_page_of_plain_words_still_travels_whole(self, db_session, make_word) -> None:
        """The cap must not slow a list that has no audio in it."""
        from extraschool_api.services import examiner_sync as service

        for n in range(120):
            make_word(f"plain{n:03d}")

        result = await service.delta(db_session, since=0, limit=500)

        assert len(result.words) == 120
        assert not result.has_more

    async def test_a_page_heavy_with_recordings_is_cut_short(self, db_session, make_word) -> None:
        from extraschool_api.services import examiner_sync as service

        for n in range(120):
            make_word(f"spoken{n:03d}", audio_key=f"audio/{n}.mp3")

        result = await service.delta(db_session, since=0, limit=500)

        assert len(result.words) == service.AUDIO_PER_PAGE
        assert result.has_more, "the rest must still be offered"
        assert result.server_version == result.words[-1].version

    async def test_paging_through_reaches_every_word(self, db_session, make_word) -> None:
        """The cap must not lose anything, only spread it.

        The failure this guards against is a laptop that syncs, reports
        success, and is quietly missing words -- which nobody discovers
        until a contest asks for one.
        """
        from extraschool_api.services import examiner_sync as service

        for n in range(120):
            make_word(f"spoken{n:03d}", audio_key=f"audio/{n}.mp3")

        seen: list[str] = []
        since = 0
        for _ in range(20):
            page = await service.delta(db_session, since=since, limit=500)
            seen.extend(w.word for w in page.words)
            since = page.server_version
            if not page.has_more:
                break
        else:
            raise AssertionError("paging never finished")

        assert len(seen) == 120
        assert len(set(seen)) == 120


class TestServingRecordingsWithoutASignature:
    """What the public word bucket changes, and what it must not.

    Signing was the whole cost of a sync. Each presigned URL is a round trip
    to IAM -- there is no private key, by ADR 0004 -- so a full list of
    12,485 recordings spent about twenty minutes signing before a laptop had
    downloaded anything, and the pages had to be cut to fifty words to stay
    inside the client's timeout. A public object needs no signature, so both
    the cost and the cap go.
    """

    async def test_a_page_is_not_cut_short_when_nothing_is_signed(
        self, db_session, make_word
    ) -> None:
        from extraschool_api.services import examiner_sync as service

        for n in range(120):
            make_word(f"spoken{n:03d}", audio_key=f"words/{n}/a.mp3")

        # What the router passes once GCS_WORDS_BUCKET is set.
        result = await service.delta(db_session, since=0, limit=500, audio_cap=None)

        assert len(result.words) == 120, "the cap exists to bound signing, and nothing is signed"
        assert not result.has_more

    async def test_the_cap_still_applies_while_signing(self, db_session, make_word) -> None:
        """The fallback must keep working: production applies Terraform by
        hand, so the code runs for a while with no words bucket set."""
        from extraschool_api.services import examiner_sync as service

        for n in range(120):
            make_word(f"spoken{n:03d}", audio_key=f"words/{n}/a.mp3")

        result = await service.delta(db_session, since=0, limit=500)

        assert len(result.words) == service.AUDIO_PER_PAGE
        assert result.has_more

    async def test_the_delta_hands_out_public_urls_and_signs_nothing(
        self,
        client: AsyncClient,
        token: str,
        make_word: Callable[..., Word],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        from extraschool_api.routers import examiner_sync as router

        monkeypatch.setattr(router, "word_audio_base_url", lambda _s: "https://bucket.test")

        def refuse(keys):  # pragma: no cover - the point is that it is not called
            raise AssertionError("signed a URL when the bucket is public")

        monkeypatch.setattr(router, "sign_page", refuse)
        word = make_word("atlas", audio_key="words/abc/def.mp3")

        response = await client.get(f"{BASE}/sync", params={"since": 0}, headers=auth(token))

        assert response.status_code == 200, response.text
        got = response.json()["data"]["words"][0]
        assert got["id"] == str(word.id)
        assert got["audio_url"] == "https://bucket.test/words/abc/def.mp3"

    async def test_a_word_with_no_recording_still_has_no_url(
        self,
        client: AsyncClient,
        token: str,
        make_word: Callable[..., Word],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """A built URL is cheap, which makes it tempting to build one for
        every word. A URL to an object that was never written is a 404 the
        laptop retries three times before giving up on a word it could have
        spoken in the British voice immediately."""
        from extraschool_api.routers import examiner_sync as router

        monkeypatch.setattr(router, "word_audio_base_url", lambda _s: "https://bucket.test")
        make_word("silent")

        response = await client.get(f"{BASE}/sync", params={"since": 0}, headers=auth(token))

        assert response.json()["data"]["words"][0]["audio_url"] is None
