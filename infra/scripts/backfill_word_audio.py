"""Generate the Indian voice for words that have none.

    uv run python infra/scripts/backfill_word_audio.py --class 1
    uv run python infra/scripts/backfill_word_audio.py            # everything

The queued `backfill_word_audio` task does the same work in production, a
page at a time, chained. This is the hand-run version: it takes a class, so
one can be made ready for a session without waiting for the rest, and it
prints progress, which a queued job cannot.

Safe to stop and start again. A word is skipped when its stored key already
matches the text and voice, so nothing is generated or paid for twice.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from extraschool_api.models.word import Scope, Word
from extraschool_api.services.storage import build_object_store
from extraschool_api.services.word_audio import GoogleTts, generate_for_word
from extraschool_api.settings import get_settings

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--class", dest="klass", type=int, default=None)
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args()

    settings = get_settings()
    print(f"voice  : {settings.tts_voice} ({settings.tts_language})")
    print(f"bucket : {settings.gcs_bucket}")
    print(f"project: {settings.google_cloud_project}")

    engine = create_async_engine(str(settings.database_url))
    maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    store = build_object_store(settings)
    speak = GoogleTts(project=settings.google_cloud_project)

    async with maker() as session:
        query = select(Word.id, Word.word).where(
            Word.deleted_at.is_(None),
            Word.audio_key.is_(None),
            ~((Word.scope == Scope.NATIONAL.value) & (Word.level == 1)),
        )
        if args.klass is not None:
            query = query.where(Word.class_number == args.klass)
        query = query.order_by(Word.word)
        if args.limit:
            query = query.limit(args.limit)

        rows = list((await session.execute(query)).all())
        print(f"\n{len(rows)} words to speak\n")

        started = time.monotonic()
        done = failed = 0
        for index, (word_id, text) in enumerate(rows, start=1):
            try:
                if await generate_for_word(session, settings, store, speak, word_id=word_id):
                    done += 1
            except Exception as error:
                # One word that will not speak must not end the run. The
                # examiner's British voice still says it, and the next pass
                # picks it up because its key is still null.
                failed += 1
                print(f"  {text}: {error}")
            if index % 25 == 0 or index == len(rows):
                rate = index / max(time.monotonic() - started, 0.001)
                left = (len(rows) - index) / max(rate, 0.001)
                print(f"  {index}/{len(rows)}  {rate:.1f}/s  ~{left:.0f}s left", flush=True)

    await engine.dispose()
    print(f"\nspoken {done}, failed {failed}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
