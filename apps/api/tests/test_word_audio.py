"""The second voice (the Indian one), generated server-side.

The British voice is Piper on the laptop and is not touched by any of this.
What is tested here is the half that can go quietly wrong: paying Google
twice for the same word, serving yesterday's pronunciation after a word was
corrected, and generating audio for a round that plays nothing.
"""

from __future__ import annotations

import hashlib
import uuid

import pytest
from httpx import AsyncClient

from extraschool_api.models.user import User
from extraschool_api.models.word import Word
from extraschool_api.services import word_audio
from extraschool_api.settings import Settings

WORDS = "/api/words"
DEVICE = {"id": "device-voice", "name": "DESKTOP-HALL", "platform": "Windows 10.0.26200"}


@pytest.fixture
async def examiner_token(
    client: AsyncClient,
    make_user,
    grant,
    sent_emails,
) -> str:
    """A signed-in examiner, the way test_examiner_sync gets one."""
    import re

    from extraschool_api.security.permissions import Role

    user = make_user(email="voice@school.example", name="A Examiner", password=None)
    grant(user, Role.EXAMINER)
    await client.post("/api/auth/examiner/otp/request", json={"email": user.email})
    code = ""
    for body in reversed(sent_emails()):
        found = re.search(r"[0-9]{6}", body)
        if found:
            code = found.group(0)
            break
    response = await client.post(
        "/api/auth/examiner/otp/verify",
        json={"email": user.email, "code": code, "device": DEVICE},
    )
    assert response.status_code == 200, response.text
    return str(response.json()["data"]["access_token"])


class FakeStore:
    """Records what was written, and signs a URL that names the key."""

    def __init__(self) -> None:
        self.written: dict[str, bytes] = {}

    def write(self, key: str, data: bytes, *, content_type: str) -> None:
        assert content_type == word_audio.CONTENT_TYPE
        self.written[key] = data

    def download_url(self, key: str, *, download_as: str | None = None):
        from extraschool_api.services.storage import SignedUrl

        return SignedUrl(url=f"https://example.test/{key}", expires_in=900)


class CountingVoice:
    """A synthesiser that says how often it was actually called."""

    def __init__(self, audio: bytes = b"ID3fake-mp3-bytes") -> None:
        self.audio = audio
        self.calls: list[tuple[str, str]] = []

    def __call__(self, text: str, *, voice: str, language: str) -> bytes:
        self.calls.append((text, voice))
        return self.audio


@pytest.fixture
def tts(settings: Settings) -> Settings:
    """The real test settings, with the second voice named."""
    return settings.model_copy(
        update={
            "tts_voice": "en-IN-Neural2-A",
            "tts_language": "en-IN",
            "google_cloud_project": "p",
        }
    )


async def a_word(client: AsyncClient, **overrides) -> uuid.UUID:
    body = {"word": "elephant", "meaning": "a large animal", "level": 2, "scope": "state"}
    body.update(overrides)
    response = await client.post(WORDS, json=body)
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["data"]["id"])


# ------------------------------------------------------------- what is spoken


class TestWhichWordsGetAudio:
    def test_a_word_that_is_played_aloud_does(self) -> None:
        assert word_audio.needs_audio(Word(word="A", level=2, scope="state"))
        assert word_audio.needs_audio(Word(word="A", level=1, scope="state"))
        assert word_audio.needs_audio(Word(word="A", level=2, scope="national"))

    def test_the_reading_round_does_not(self) -> None:
        # The national first round shows a transcription and plays nothing.
        # Generating for those 840 words is paying to store silence that
        # nothing in the app can trigger.
        assert not word_audio.needs_audio(Word(word="A", level=1, scope="national"))

    def test_a_withdrawn_word_does_not(self) -> None:
        row = Word(word="A", level=2, scope="state")
        row.deleted_at = __import__("datetime").datetime.now(__import__("datetime").UTC)
        assert not word_audio.needs_audio(row)


class TestWhatIsSentToGoogle:
    def test_the_word_gets_a_full_stop(self) -> None:
        # The same trick the examiner uses before handing text to Piper: a
        # model given no sentence-final context clips the last phoneme, and
        # ELEPHANT came back as "elepan".
        assert word_audio.for_synthesis("ELEPHANT") == "ELEPHANT."

    def test_punctuation_is_not_doubled(self) -> None:
        assert word_audio.for_synthesis("ELEPHANT.") == "ELEPHANT."

    def test_the_name_covers_the_voice_as_well_as_the_text(self) -> None:
        # Without the voice in the hash, changing voices would leave every
        # word pointing at a recording in the old one, and nothing on the
        # laptop could tell.
        a = word_audio.text_hash("ELEPHANT", "en-IN-Neural2-A")
        b = word_audio.text_hash("ELEPHANT", "en-IN-Neural2-B")
        assert a != b
        assert a == word_audio.text_hash("ELEPHANT", "en-IN-Neural2-A")


# -------------------------------------------------------------- generating it


class TestGenerating:
    async def test_stores_the_audio_and_records_where(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        word_id = await a_word(client)
        store, voice = FakeStore(), CountingVoice()

        assert await word_audio.generate_for_word(db_session, tts, store, voice, word_id=word_id)

        row = await db_session.get(Word, word_id)
        assert row.audio_key in store.written
        assert row.audio_hash == hashlib.sha256(voice.audio).hexdigest()
        assert row.audio_generated_at is not None

    async def test_running_it_again_does_not_pay_google_twice(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        # What makes a backfill safe to re-run and a queue retry free.
        word_id = await a_word(client)
        store, voice = FakeStore(), CountingVoice()
        s = tts

        await word_audio.generate_for_word(db_session, s, store, voice, word_id=word_id)
        assert (
            await word_audio.generate_for_word(db_session, s, store, voice, word_id=word_id)
            is False
        )
        assert len(voice.calls) == 1

    async def test_skips_the_reading_round(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        word_id = await a_word(
            client, word="abattoir", level=1, scope="national", phonetic="ˈæbətwɑː"
        )
        store, voice = FakeStore(), CountingVoice()

        assert (
            await word_audio.generate_for_word(db_session, tts, store, voice, word_id=word_id)
            is False
        )
        assert voice.calls == []

    async def test_a_word_that_vanished_is_not_an_error(self, db_session, tts: Settings) -> None:
        # The queue can deliver a job after the word was withdrawn.
        assert (
            await word_audio.generate_for_word(
                db_session, tts, FakeStore(), CountingVoice(), word_id=uuid.uuid4()
            )
            is False
        )


class TestWhatTheBackfillPicksUp:
    async def test_lists_words_with_no_recording(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        word_id = await a_word(client)
        assert word_id in await word_audio.words_without_audio(db_session, limit=10)

    async def test_leaves_out_the_reading_round(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        word_id = await a_word(client, word="abattoir", level=1, scope="national", phonetic="ˈæb")
        assert word_id not in await word_audio.words_without_audio(db_session, limit=10)

    async def test_leaves_out_what_is_already_done(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        word_id = await a_word(client)
        await word_audio.generate_for_word(
            db_session, tts, FakeStore(), CountingVoice(), word_id=word_id
        )
        assert word_id not in await word_audio.words_without_audio(db_session, limit=10)


class TestItDoesNotBlockEverythingElse:
    """Speaking a word must not stop the API answering.

    The handler runs in the same container as the API. Both the call to
    Google and the write to storage are blocking socket calls, and made
    from the event loop they stop this process serving anything at all --
    not a sign-in, not a sync, not the portal. A backfill of twelve
    thousand words would have held the loop for hours.
    """

    #: Long enough that a busy machine is never the reason this fails,
    #: short enough that the failure is not a coffee break.
    PATIENCE = 5.0

    async def test_other_work_continues_while_a_word_is_being_spoken(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        import asyncio
        import threading

        word_id = await a_word(client)
        started = threading.Event()
        release = threading.Event()
        ticks = 0

        def slow_speak(text: str, *, voice: str, language: str) -> bytes:
            """Blocks where the real one blocks: on a socket.

            What it returns is the evidence. Only the loop can release it,
            so `released` means the loop kept running while this call was
            outstanding, and `stuck` means nothing else ran at all until
            the call gave up on its own.
            """
            started.set()
            freed = release.wait(timeout=self.PATIENCE)
            return b"ID3released" if freed else b"ID3stuck"

        store = FakeStore()
        task = asyncio.create_task(
            word_audio.generate_for_word(db_session, tts, store, slow_speak, word_id=word_id)
        )

        for _ in range(200):
            if started.is_set():
                break
            await asyncio.sleep(0.01)
        assert started.is_set(), "the synthesiser never started"

        # Other work, on the loop, while the synthesiser is still out on
        # its socket. This is the part that used to be impossible.
        for _ in range(5):
            await asyncio.sleep(0.01)
            ticks += 1
        release.set()

        assert await asyncio.wait_for(task, timeout=self.PATIENCE * 2) is True
        assert ticks == 5
        assert list(store.written.values()) == [b"ID3released"], (
            "the loop was blocked: nothing else got a turn until the synthesiser timed out"
        )


# ------------------------------------------------- what the portal is told


class TestTheProgressThePortalShows:
    """The line above the word table: "412 of 450 words have an Indian voice".

    Asked for because generation is invisible. A word added in the portal
    is queued and spoken a second or two later, but a spreadsheet of six
    hundred takes minutes, and until now the only way to know whether it
    had finished was to start a contest and listen.

    The number that can quietly go wrong here is the denominator, not the
    numerator.
    """

    async def progress(self, db_session) -> word_audio.AudioProgress:
        return await word_audio.audio_progress(db_session)

    async def test_a_new_word_is_waiting_for_its_voice(
        self, client: AsyncClient, signed_in: User, db_session
    ) -> None:
        await a_word(client)
        now = await self.progress(db_session)
        assert (now.spoken, now.speakable, now.pending) == (0, 1, 1)
        assert not now.done

    async def test_generating_moves_it_across(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        word_id = await a_word(client)
        await word_audio.generate_for_word(
            db_session, tts, FakeStore(), CountingVoice(), word_id=word_id
        )
        now = await self.progress(db_session)
        assert (now.spoken, now.speakable, now.pending) == (1, 1, 0)
        assert now.done

    async def test_the_reading_round_is_not_counted_as_waiting(
        self, client: AsyncClient, signed_in: User, db_session
    ) -> None:
        """The one that would have made the bar never fill.

        A national level 1 word is shown as a transcription and never
        played. Counted in the denominator it would sit unspoken for ever,
        and a portal that says "0 of 840" after a finished run is a portal
        nobody believes the next time.
        """
        await a_word(client, word="cat", level=1, scope="national", phonetic="/kat/", meaning=None)
        now = await self.progress(db_session)
        assert (now.spoken, now.speakable) == (0, 0)
        assert now.done, "nothing is waiting, so the portal must not nag"

    async def test_it_says_how_many_words_are_never_played(
        self, client: AsyncClient, signed_in: User, db_session
    ) -> None:
        """The number that stops the portal looking broken.

        The cards above the table count every word; this line counts only
        the ones that are played. On the test list those are 600 and 480,
        and a progress line reading "480 of 480" beside a card reading
        600 reads as 120 words lost. So the gap is named rather than left
        for somebody to work out.
        """
        await a_word(client, word="alpha", level=2, scope="state")
        await a_word(client, word="delta", level=1, scope="national", phonetic="/d/", meaning=None)
        now = await self.progress(db_session)
        assert (now.speakable, now.never_played) == (1, 1)
        # The two together are the word count, which is what makes the
        # sentence in the portal add up.
        assert now.speakable + now.never_played == 2

    async def test_a_withdrawn_word_is_in_neither_number(
        self, client: AsyncClient, signed_in: User, db_session
    ) -> None:
        """A withdrawn reading-round word must not be counted as excused.

        `never_played` is shown as "the other N words", so counting a
        deleted one would make the sentence claim more words than the
        list holds.
        """
        word_id = await a_word(
            client, word="delta", level=1, scope="national", phonetic="/d/", meaning=None
        )
        assert (await client.delete(f"{WORDS}/{word_id}")).status_code == 200
        now = await self.progress(db_session)
        assert (now.speakable, now.never_played) == (0, 0)

    async def test_a_withdrawn_word_stops_counting(
        self, client: AsyncClient, signed_in: User, db_session
    ) -> None:
        word_id = await a_word(client)
        assert (await client.delete(f"{WORDS}/{word_id}")).status_code == 200
        now = await self.progress(db_session)
        assert (now.spoken, now.speakable) == (0, 0)

    async def test_the_denominator_agrees_with_needs_audio(
        self, client: AsyncClient, signed_in: User, db_session
    ) -> None:
        """The drift test, and the reason this class exists.

        `needs_audio` decides in Python what gets generated; the count
        decides in SQL what is being waited for. They are two spellings of
        one rule, and if they ever disagree the portal shows a bar that
        never fills, or says ready while words are still silent. Neither
        failure announces itself, so it is asserted rather than trusted.
        """
        from extraschool_api.models.word import Word as Row

        made = [
            await a_word(client, word="alpha", level=2, scope="state"),
            await a_word(client, word="bravo", level=1, scope="state", meaning=None),
            await a_word(client, word="charlie", level=2, scope="national"),
            await a_word(
                client, word="delta", level=1, scope="national", phonetic="/d/", meaning=None
            ),
        ]
        rows = [await db_session.get(Row, word_id) for word_id in made]
        assert len(rows) == 4 and all(rows)

        expected = sum(1 for row in rows if word_audio.needs_audio(row))
        assert expected == 3, "the four combinations should be three speakable and one read"
        assert (await self.progress(db_session)).speakable == expected


class TestTheProgressEndpoint:
    async def test_it_answers_with_the_numbers(self, client: AsyncClient, signed_in: User) -> None:
        await a_word(client)
        response = await client.get(f"{WORDS}/audio")
        assert response.status_code == 200, response.text
        body = response.json()["data"]
        assert body == {
            "spoken": 0,
            "speakable": 1,
            "pending": 1,
            "never_played": 0,
            "done": False,
        }

    async def test_it_is_not_shadowed_by_the_word_route(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """`/words/audio` must not be read as `/words/{word_id}`.

        Declared after the UUID path it would 422 about an invalid UUID,
        which points at the caller rather than at the route order.
        """
        response = await client.get(f"{WORDS}/audio")
        assert response.status_code == 200, response.text

    async def test_it_needs_a_signed_in_user(self, client: AsyncClient) -> None:
        assert (await client.get(f"{WORDS}/audio")).status_code == 401


# ------------------------------------------------- what asks for it to be made


class TestWhatQueuesGeneration:
    """Landed 2026-11-23, and the reason matters.

    Before this, nothing enqueued anything: a word added in the portal was
    spoken in British for ever, until somebody remembered to run a
    backfill. That is a thing remembered the day after a contest.
    """

    @pytest.fixture
    def queued(self, monkeypatch: pytest.MonkeyPatch):
        from extraschool_api.services import tasks as task_module

        calls: list[dict] = []

        async def record(self, name, payload=None, *, key=None, delay=None):
            calls.append({"name": name, "payload": payload, "key": key})
            return key or name

        monkeypatch.setattr(task_module.InlineQueue, "enqueue", record)
        return lambda: calls

    async def test_a_new_word_is_queued(self, client: AsyncClient, signed_in: User, queued) -> None:
        word_id = await a_word(client)
        jobs = queued()
        assert [j["name"] for j in jobs] == ["generate_word_audio"]
        assert jobs[0]["payload"] == {"word_id": str(word_id)}

    async def test_a_corrected_spelling_is_queued_again(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        word_id = await a_word(client)
        before = len(queued())

        await client.patch(f"{WORDS}/{word_id}", json={"word": "elephants"})
        assert len(queued()) == before + 1

    async def test_a_corrected_meaning_is_not(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        # The meaning is shown, not spoken. Regenerating on every typo fix
        # would be paying for identical audio.
        word_id = await a_word(client)
        before = len(queued())

        await client.patch(f"{WORDS}/{word_id}", json={"meaning": "a very large animal"})
        assert len(queued()) == before

    async def test_asking_twice_for_the_same_spelling_is_one_job(self) -> None:
        """What the key is actually for: a retry is not new work."""
        from extraschool_api.services.words import queue_audio

        keys: list[str | None] = []

        class Recorder:
            async def enqueue(self, name, payload=None, *, key=None, delay=None):
                keys.append(key)
                return key

        word_id = uuid.uuid4()
        await queue_audio(Recorder(), [(word_id, "elephant")])
        await queue_audio(Recorder(), [(word_id, "elephant")])

        assert len(set(keys)) == 1

    async def test_a_change_of_case_is_still_a_change(self) -> None:
        """Because the bookkeeping cares even though the sound does not.

        `update_word` clears `audio_key` for a change of case like any
        other, and the stored object is named after the exact text. A key
        that folded case would clear the recording and then refuse to
        make a new one, which is the bug this key exists to prevent
        wearing a smaller hat.
        """
        from extraschool_api.services.words import queue_audio

        keys: list[str | None] = []

        class Recorder:
            async def enqueue(self, name, payload=None, *, key=None, delay=None):
                keys.append(key)
                return key

        word_id = uuid.uuid4()
        await queue_audio(Recorder(), [(word_id, "PLAYGROUND")])
        await queue_audio(Recorder(), [(word_id, "Playground")])

        assert len(set(keys)) == 2

    async def test_a_rename_is_new_work(self, client: AsyncClient, signed_in: User, queued) -> None:
        """The bug this replaced a test for.

        Keyed on the row alone, the second spelling matched a key that had
        already succeeded, the queue answered "already done", and the word
        kept its cleared key for ever. `play` corrected to `playground`
        lost its Indian voice silently and fell back to British -- the one
        outcome this path exists to prevent.
        """
        word_id = await a_word(client)
        await client.patch(f"{WORDS}/{word_id}", json={"word": "elephants"})
        await client.patch(f"{WORDS}/{word_id}", json={"word": "elephantine"})

        keys = {j["key"] for j in queued()}
        assert len(keys) == 3, "each spelling is its own job"
        assert all(k.startswith(f"word-audio-{word_id}-") for k in keys)


class TestWhenGenerationActuallySucceeds:
    """Every other test here lets the job fail, and that hid a bug.

    With no bucket configured the handler raises, nothing commits, and the
    row the router is about to serialise is untouched. The moment
    generation *worked* -- which is to say, the moment the feature did what
    it is for -- the inline queue ran the handler in the same session, that
    handler committed, the row expired, and the response builder reached
    for attributes it could no longer load. The word was saved and the
    caller got a 500.
    """

    @pytest.fixture
    def generation_works(self, monkeypatch: pytest.MonkeyPatch):
        from extraschool_api.services import word_audio

        monkeypatch.setattr(word_audio, "build_object_store", lambda _settings: FakeStore())
        monkeypatch.setattr(
            word_audio, "GoogleTts", lambda project: CountingVoice(b"ID3realish-bytes")
        )

    async def test_adding_a_word_answers_201_not_500(
        self, client: AsyncClient, signed_in: User, generation_works
    ) -> None:
        response = await client.post(
            WORDS, json={"word": "elephant", "meaning": "big", "level": 2, "scope": "state"}
        )
        assert response.status_code == 201, response.text
        assert response.json()["data"]["word"].lower() == "elephant"

    async def test_renaming_a_word_answers_200_not_500(
        self, client: AsyncClient, signed_in: User, generation_works
    ) -> None:
        word_id = await a_word(client)
        response = await client.patch(f"{WORDS}/{word_id}", json={"word": "elephants"})
        assert response.status_code == 200, response.text


# --------------------------------------------------- when the word is corrected


class TestCorrectingAWord:
    async def test_a_new_spelling_drops_the_old_recording(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        """The fault this prevents is the worst-sounding one.

        A wrong recording beats no recording only if you never hear it: the
        Indian voice would say yesterday's word while today's is on screen.
        """
        word_id = await a_word(client)
        await word_audio.generate_for_word(
            db_session, tts, FakeStore(), CountingVoice(), word_id=word_id
        )

        response = await client.patch(f"{WORDS}/{word_id}", json={"word": "elephants"})
        assert response.status_code == 200, response.text

        db_session.expire_all()
        row = await db_session.get(Word, word_id)
        assert row.audio_key is None
        assert row.audio_hash is None
        # And it is back in the queue, rather than silently never spoken.
        assert word_id in await word_audio.words_without_audio(db_session, limit=10)

    async def test_an_edit_that_is_not_a_rename_keeps_it(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings
    ) -> None:
        # Correcting a meaning does not change how the word sounds, and
        # regenerating every word on every typo fix would be wasteful.
        word_id = await a_word(client)
        await word_audio.generate_for_word(
            db_session, tts, FakeStore(), CountingVoice(), word_id=word_id
        )
        before = (await db_session.get(Word, word_id)).audio_key

        await client.patch(f"{WORDS}/{word_id}", json={"meaning": "a very large animal"})

        db_session.expire_all()
        assert (await db_session.get(Word, word_id)).audio_key == before


# --------------------------------------------------------- reaching the laptop


class TestSyncCarriesIt:
    async def test_a_word_with_no_recording_syncs_without_a_url(
        self, client: AsyncClient, signed_in: User, examiner_token: str
    ) -> None:
        await a_word(client)
        delta = (
            await client.get(
                "/api/examiner/sync?since=0",
                headers={"Authorization": f"Bearer {examiner_token}"},
            )
        ).json()["data"]
        assert delta["words"], "the word should still sync"
        assert all(w["audio_url"] is None for w in delta["words"])

    async def test_the_hash_travels_so_a_download_can_be_checked(
        self, client: AsyncClient, signed_in: User, db_session, tts: Settings, examiner_token: str
    ) -> None:
        # A truncated MP3 is not silence. It plays half a word and stops, in
        # front of a room of children, which is why the laptop checks.
        word_id = await a_word(client)
        voice = CountingVoice()
        await word_audio.generate_for_word(db_session, tts, FakeStore(), voice, word_id=word_id)

        delta = (
            await client.get(
                "/api/examiner/sync?since=0",
                headers={"Authorization": f"Bearer {examiner_token}"},
            )
        ).json()["data"]
        row = next(w for w in delta["words"] if w["id"] == str(word_id))
        assert row["audio_hash"] == hashlib.sha256(voice.audio).hexdigest()
