"""Put the Indian voice on this laptop, without the bucket in between.

    uv run python infra/scripts/seed_indian_audio_locally.py --class 1

**A test harness, not a shortcut.** In production the portal generates each
recording, stores it, and sync downloads it by signed URL. Signing needs a
service account this machine cannot impersonate -- only the service
accounts hold `serviceAccountTokenCreator` on each other -- and granting a
developer that is an IAM change, not something to do in passing.

So this writes exactly what a successful download leaves behind: the MP3 in
the examiner's audio folder under the name `audioPath` would have given it,
and a row in `audio` with voice 'indian'. The app cannot tell the
difference, which is the point -- everything downstream of the download is
then being tested for real: the toggle, the branch in `readOrSpeak`, the
fallback, the marker on the stage, playback.

What it does *not* test is the portal half -- generation, storage, signing,
the sync delta carrying a URL. That half has its own tests in
apps/api/tests/test_word_audio.py.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import os
import sqlite3
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from extraschool_api.models.word import Scope, Word
from extraschool_api.services.word_audio import GoogleTts
from extraschool_api.settings import get_settings

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

#: Where the dev build keeps its data. The packaged app uses a different
#: name, which is why this script is for a developer's machine only.
USER_DATA = Path(os.environ["APPDATA"]) / "ExtraSchool Examiner (dev)"


def audio_path(word_id: str, digest: str) -> str:
    """`audioPath` from sync/audio.ts, so the app finds what it expects."""
    return f"{word_id}-{digest[:16]}.mp3"


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--class", dest="klass", type=int, default=None)
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args()

    settings = get_settings()
    db_file = USER_DATA / "examiner.db"
    audio_dir = USER_DATA / "audio"
    if not db_file.exists():
        print(f"No examiner database at {db_file}. Sign in to the app once first.")
        return 1
    audio_dir.mkdir(parents=True, exist_ok=True)

    print(f"voice   : {settings.tts_voice}")
    print(f"laptop  : {db_file}")

    speak = GoogleTts(project=settings.google_cloud_project)
    engine = create_async_engine(str(settings.database_url))
    maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with maker() as session:
        query = select(Word.id, Word.word).where(
            Word.deleted_at.is_(None),
            ~((Word.scope == Scope.NATIONAL.value) & (Word.level == 1)),
        )
        if args.klass is not None:
            query = query.where(Word.class_number == args.klass)
        query = query.order_by(Word.word)
        if args.limit:
            query = query.limit(args.limit)
        rows = list((await session.execute(query)).all())
    await engine.dispose()

    laptop = sqlite3.connect(db_file)
    # Only words this laptop has actually synced. Seeding a recording for a
    # word it does not know would violate the foreign key, and the row
    # would be meaningless anyway.
    known = {r[0] for r in laptop.execute("SELECT id FROM words")}
    todo = [(wid, text) for wid, text in rows if str(wid) in known]
    print(f"words   : {len(todo)} of {len(rows)} are on this laptop\n")

    started = time.monotonic()
    done = skipped = failed = 0
    for index, (word_id, text) in enumerate(todo, start=1):
        key = str(word_id)
        existing = laptop.execute(
            "SELECT path FROM audio WHERE word_id = ? AND voice = 'indian'", (key,)
        ).fetchone()
        if existing and (audio_dir / existing[0]).exists():
            skipped += 1
            continue
        try:
            audio = speak(text, voice=settings.tts_voice, language=settings.tts_language)
        except Exception as error:
            failed += 1
            print(f"  {text}: {error}")
            continue

        digest = hashlib.sha256(audio).hexdigest()
        name = audio_path(key, digest)
        (audio_dir / name).write_bytes(audio)
        laptop.execute(
            """INSERT INTO audio (word_id, voice, path, bytes, sha256, fetched_at)
               VALUES (?, 'indian', ?, ?, ?, ?)
               ON CONFLICT (word_id, voice) DO UPDATE SET
                 path = excluded.path, bytes = excluded.bytes,
                 sha256 = excluded.sha256, fetched_at = excluded.fetched_at""",
            (key, name, len(audio), digest, datetime.now(UTC).isoformat()),
        )
        laptop.commit()
        done += 1
        if index % 25 == 0 or index == len(todo):
            rate = index / max(time.monotonic() - started, 0.001)
            print(f"  {index}/{len(todo)}  {rate:.1f}/s", flush=True)

    laptop.close()
    print(f"\nseeded {done}, already had {skipped}, failed {failed}")
    print("Restart is not needed: the app reads the table on each word.")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
