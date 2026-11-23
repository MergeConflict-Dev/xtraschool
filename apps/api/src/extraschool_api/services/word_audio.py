"""Speaking a word with Google, so the examiner can offer a second voice.

ADR 0010 took word audio off the laptop's path: Piper runs there and needs
no network. That decision stands for the **British** voice and is not being
revisited. What changed is that Piper has no Indian English voice at all --
its catalogue is en_GB and en_US, and its Hindi, Malayalam, Marathi and
Telugu models apply those languages' phonology to English spelling and will
not say these words. So an Indian voice can only come from a service, and
the examiner chooses between the two on the stage.

**The key never leaves the server.** A Google key inside an installer is a
key anybody with the installer can extract and spend. The laptop asks this
API, which calls Google and stores the result; the laptop then downloads it
by signed URL and caches it like any other file. That also means a word is
paid for once across every laptop rather than once per laptop.

**Keyed by what was said, not by which word.** `word_audio_key` hashes the
spoken text, so correcting a word's spelling writes a new object rather
than leaving yesterday's pronunciation under today's name. The same reason
the examiner's own cache hashes its text.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol
from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models.word import Scope, Word
from ..settings import Settings
from .storage import ObjectStore, build_word_audio_store, word_audio_key
from .tasks import task

log = structlog.get_logger(__name__)

ENDPOINT = "https://texttospeech.googleapis.com/v1/text:synthesize"
CONTENT_TYPE = "audio/mpeg"


#: Plays as one word rather than a label read out. The examiner app appends
#: the same full stop before handing text to Piper, and for the same reason:
#: a model given no sentence-final context clips the last phoneme.
def for_synthesis(text: str) -> str:
    stripped = text.strip()
    return stripped if stripped[-1:] in ".!?,;:" else f"{stripped}."


def text_hash(text: str, voice: str) -> str:
    """What the stored object is named after.

    The voice is in the hash as well as the text. Without it, changing the
    voice would leave every word pointing at a recording in the old one,
    with nothing on the laptop able to tell.
    """
    return hashlib.sha256(f"{voice}\n{for_synthesis(text)}".encode()).hexdigest()


class Synthesiser(Protocol):
    def __call__(self, text: str, *, voice: str, language: str) -> bytes: ...


class SynthesisFailed(RuntimeError):
    """Google would not speak the word. The caller decides whether to retry."""


@dataclass
class GoogleTts:
    """The real one.

    Credentials come from the environment the way the object store's do --
    Application Default Credentials, the service account on Cloud Run, and
    `gcloud auth application-default login` on a developer's machine. No
    key file anywhere (ADR 0004).
    """

    project: str
    token: Any = None  # a google.auth credentials object, discovered lazily

    def _bearer(self) -> str:
        import google.auth
        import google.auth.transport.requests

        if self.token is None:
            try:
                self.token, _ = google.auth.default(
                    scopes=["https://www.googleapis.com/auth/cloud-platform"]
                )
            except Exception as error:
                raise SynthesisFailed(
                    "No Google credentials. Run `gcloud auth application-default login`."
                ) from error

        request = google.auth.transport.requests.Request()
        if not self.token.valid:
            self.token.refresh(request)
        return str(self.token.token)

    def __call__(self, text: str, *, voice: str, language: str) -> bytes:
        body = json.dumps(
            {
                "input": {"text": for_synthesis(text)},
                "voice": {"languageCode": language, "name": voice},
                # MP3 rather than LINEAR16: this travels to fifty laptops over
                # school networks, and the size difference is roughly tenfold
                # for a difference nobody hears on a word spoken aloud.
                "audioConfig": {"audioEncoding": "MP3"},
            }
        ).encode()

        request = urllib.request.Request(
            ENDPOINT,
            data=body,
            headers={
                "Authorization": f"Bearer {self._bearer()}",
                "x-goog-user-project": self.project,
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as answer:
                payload = json.loads(answer.read())
        except urllib.error.HTTPError as error:
            raise SynthesisFailed(f"Google answered {error.code}") from error
        except OSError as error:
            raise SynthesisFailed("Google could not be reached") from error

        audio = payload.get("audioContent")
        if not audio:
            raise SynthesisFailed("Google answered without any audio")
        return base64.b64decode(audio)


def needs_audio(word: Word) -> bool:
    """Whether this word is ever spoken aloud.

    The national first round is read, not heard: the student is shown a
    transcription and nothing is played. Generating for those 840 words
    would be paying to store silence nobody can trigger.
    """
    if word.deleted_at is not None:
        return False
    return not (word.scope == Scope.NATIONAL.value and word.level == 1)


async def generate_for_word(
    db: AsyncSession,
    settings: Settings,
    store: ObjectStore,
    speak: Synthesiser,
    *,
    word_id: UUID,
) -> bool:
    """Make and store one word's recording. True when something was written.

    Idempotent by construction: the object is named after the text and the
    voice, so a word whose `audio_key` already matches is skipped without a
    call to Google. That is what makes a backfill safe to run twice and a
    retry free.
    """
    word = (await db.execute(select(Word).where(Word.id == word_id))).scalar_one_or_none()
    if word is None or not needs_audio(word):
        return False

    digest = text_hash(word.word, settings.tts_voice)
    key = word_audio_key(word.id, digest)
    if word.audio_key == key:
        return False

    # Both of these are blocking socket calls, and both used to be made
    # straight from the event loop. A word takes roughly half a second to
    # speak and a moment more to store, and for all of it this process
    # answered nothing else: not a sign-in, not a sync, not the portal. A
    # backfill of twelve thousand words would have held the loop for hours
    # on the same container that serves the API.
    #
    # Only these two move off the loop. The session stays where it is --
    # a SQLAlchemy session belongs to one task and must not be touched
    # from a thread.
    audio = await asyncio.to_thread(
        speak, word.word, voice=settings.tts_voice, language=settings.tts_language
    )
    await asyncio.to_thread(store.write, key, audio, content_type=CONTENT_TYPE)

    word.audio_key = key
    # The hash of the bytes, not of the text: this is what the laptop checks
    # a finished download against. A truncated MP3 is not silence -- it
    # plays half a word and stops, in front of a room of children.
    word.audio_hash = hashlib.sha256(audio).hexdigest()
    word.audio_generated_at = datetime.now(UTC)
    await db.commit()

    log.info("word_audio_generated", word=word.word, bytes=len(audio), voice=settings.tts_voice)
    return True


async def words_without_audio(db: AsyncSession, *, limit: int) -> list[UUID]:
    """The next words a backfill should do, newest decisions first.

    Ordered by id so a run that stops half way and starts again does not
    keep picking the same page.
    """
    rows = await db.execute(
        select(Word.id)
        .where(
            Word.deleted_at.is_(None),
            # Null means either never spoken, or spoken and then renamed --
            # `update_word` clears the key when the spelling changes, which
            # is what puts a corrected word back in this queue.
            Word.audio_key.is_(None),
            ~((Word.scope == Scope.NATIONAL.value) & (Word.level == 1)),
        )
        .order_by(Word.id)
        .limit(limit)
    )
    return list(rows.scalars())


@dataclass(frozen=True)
class AudioProgress:
    """How much of the word list can be said in the Indian voice.

    `speakable` is the denominator, and it is deliberately not the word
    count. The national first round is read from a transcription and never
    played, so those words are not waiting for anything; counted, they
    would hold the number below 100% for ever and the portal would always
    look unfinished.
    """

    spoken: int
    speakable: int
    #: Words that are never played at all, and so are not waiting and not
    #: missing. Reported rather than left out because the portal shows the
    #: word count beside this one: a list of 600 whose progress line reads
    #: "480 of 480" invites the question of where the other 120 went, and
    #: an unexplained gap looks like a bug in the thing above it.
    never_played: int

    @property
    def pending(self) -> int:
        return self.speakable - self.spoken

    @property
    def done(self) -> bool:
        # `>=` rather than `==`: a word spoken and then reclassified into
        # the national first round would make `spoken` the larger of the
        # two, and "103 of 100 done" must still read as done.
        return self.spoken >= self.speakable


async def audio_progress(db: AsyncSession) -> AudioProgress:
    """The two numbers behind the portal's progress line.

    One statement, two FILTER clauses, for the same reason `word_counts`
    uses them: numbers that are shown as a fraction of each other must be
    counted in the same pass, or a word generated between two queries
    makes the fraction briefly impossible.

    The predicate here is `needs_audio` in SQL. The two are tested against
    each other, because a drift between them would show as a progress bar
    that never fills and nobody would know why.
    """
    # The national first round, which is shown as a transcription and
    # never played. The predicate moves out of the WHERE clause and into
    # the FILTERs so that one pass counts both sides of it.
    reading_round = (Word.scope == Scope.NATIONAL.value) & (Word.level == 1)
    played = ~reading_round

    row = (
        await db.execute(
            select(
                func.count().filter(played).label("speakable"),
                func.count().filter(played & Word.audio_key.is_not(None)).label("spoken"),
                func.count().filter(reading_round).label("never_played"),
            ).where(Word.deleted_at.is_(None))
        )
    ).one()
    return AudioProgress(spoken=row.spoken, speakable=row.speakable, never_played=row.never_played)


# ------------------------------------------------------------------- the jobs

#: How many words one backfill pass claims before enqueueing the next.
#: Small enough that a pass finishes inside a request timeout, large enough
#: that twelve thousand words do not need twelve thousand enqueues.
BACKFILL_PAGE = 25


@task("generate_word_audio")
async def generate_word_audio(
    session: AsyncSession, payload: dict[str, Any], settings: Settings
) -> None:
    """One word. Enqueued when a word is added or its spelling changes.

    Failures raise, so the queue retries. A word without a recording is not
    a broken contest -- the examiner's British voice still speaks it, and
    the Indian voice falls back to that one word -- which is why this is a
    queued job rather than part of saving a word.
    """
    await generate_for_word(
        session,
        settings,
        build_word_audio_store(settings),
        GoogleTts(project=settings.google_cloud_project),
        word_id=UUID(str(payload["word_id"])),
    )


@task("backfill_word_audio")
async def backfill_word_audio(
    session: AsyncSession, payload: dict[str, Any], settings: Settings
) -> None:
    """Work through the words that have no recording yet, a page at a time.

    Self-chaining rather than one long job: a single pass over twelve
    thousand words would outlive any request timeout, and a crash half way
    would start again from nothing. Each pass does what it can and asks for
    the next, so progress is kept whatever happens.

    It stops when a pass finds nothing left, which is also what makes
    running it twice harmless.
    """
    store = build_word_audio_store(settings)
    speak = GoogleTts(project=settings.google_cloud_project)
    limit = int(payload.get("limit", BACKFILL_PAGE))

    ids = await words_without_audio(session, limit=limit)
    if not ids:
        log.info("backfill_word_audio_done")
        return

    for word_id in ids:
        await generate_for_word(session, settings, store, speak, word_id=word_id)

    from .tasks import build_queue

    queue = build_queue(settings, session)
    await queue.enqueue("backfill_word_audio", {"limit": limit})
