"""The Spell Bee word list (PT-038).

One row per word, soft-deleted, carrying a monotonic `version` that the
examiner app's delta sync reads. DEVELOPMENT.md section 4: "`words` (soft
delete, `version` bigint from a sequence for sync)".

**The version is set by a database trigger, not by this application.** That is
the single most important thing here. `GET /examiner/sync?since=<version>`
promises that every change since a version is in the response, and that
promise is only as good as the least careful writer. PT-048's Excel import
writes rows in bulk, a future backfill will write them from a migration, and
somebody will eventually fix a typo in psql at eight in the morning before a
contest. A Python-side `word.version = next(...)` would have to be remembered
in all four places, and the one that forgot would not fail -- it would
silently leave a word on every examiner's laptop that the portal believes it
has already delivered.

A soft delete is an UPDATE, so withdrawing a word bumps its version too. That
is what lets sync tell an examiner to stop drawing it; a hard delete would
leave the row simply absent from the delta, which is indistinguishable from
"unchanged".

`word_audio` is deliberately not a separate table, unlike in the examiner's
local database. There the two are split because the file and the row have
different lifetimes -- a download can fail, be resumed, be re-verified. Here
the audio is one immutable object in GCS named by its own hash, and the row
holds the key and the hash. A second table would hold one row per word with
a foreign key to it and nothing else of its own.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    DDL,
    BigInteger,
    CheckConstraint,
    DateTime,
    FetchedValue,
    Index,
    SmallInteger,
    String,
    Text,
    event,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey

#: The sequence the trigger draws from. Named here so the migration, the
#: trigger and any future backfill all spell it the same way.
VERSION_SEQUENCE = "words_version_seq"


class Scope(StrEnum):
    """Which contest a word belongs to.

    There were three values. A word used to be able to belong to both
    contests, which made sense while the list was one undivided pool; the
    bank is now split -- every Level 1 word is a state word, and Level 2 is
    halved between the two -- so a word belongs to one contest or the other
    and 'both' would mean a word drawn into a round it was not written for.

    Migration 0012 converted every row and 0013 stopped new ones being
    written.
    """

    NATIONAL = "national"
    STATE = "state"


#: What an examiner may draw for a given scope.
#:
#: An identity mapping, now that a word belongs to exactly one contest. Kept
#: as a mapping rather than inlined: it is the one place that answers "which
#: words may this contest draw", and a future round that borrows from
#: another pool would be a change here rather than a change everywhere this
#: is called.
POOL_FOR = {
    Scope.NATIONAL: (Scope.NATIONAL,),
    Scope.STATE: (Scope.STATE,),
}

LEVELS = (1, 2)
MAX_WORD_LENGTH = 100
#: Generous for IPA: the longest word in the bank is 15 letters, and a
#: transcription with stress marks and length marks runs longer than its
#: spelling. Bounded all the same, because this is shown on a stage screen
#: and something paragraph-length arriving here is a mistake, not a word.
MAX_PHONETIC_LENGTH = 200
MAX_MEANING_LENGTH = 1000

#: School class a word belongs to. An examiner picks one class when setting
#: up a session and is only ever asked words from it, so this is what makes a
#: single list serve every year group instead of one list per class.
MIN_CLASS = 1
MAX_CLASS = 12


class Word(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "words"
    __table_args__ = (
        CheckConstraint("level IN (1, 2)", name="level_is_1_or_2"),
        CheckConstraint(
            f"class_number IS NULL OR class_number BETWEEN {MIN_CLASS} AND {MAX_CLASS}",
            name="class_number_is_a_school_class",
        ),
        CheckConstraint("scope IN ('national', 'state')", name="scope_is_known"),
        # Stored trimmed and never empty. A word that is three spaces passes
        # every length check and is unspellable.
        CheckConstraint("word = btrim(word) AND word <> ''", name="word_is_trimmed"),
        # One spelling of a word per class at a time, across levels.
        #
        # Across levels on purpose: the same word at Level 1 and Level 2
        # would be drawn twice in one session by an examiner who moved from
        # one to the other, and the child would be asked to spell it again.
        # Partial, so a withdrawn word releases its spelling and can be
        # re-added.
        #
        # Per class, because the word banks are a book per class and the
        # common words appear in several of them with their own wording:
        # fifty words are in both the Class 1 and Class 2 handbooks, and
        # ABANDON is "the action of giving up completely" in one and "to
        # leave a place, thing, or person" in the other. This index was on
        # the spelling alone, which predates classes and assumed one
        # national list -- importing the second book then silently moved
        # those fifty rows to the new class and overwrote their meanings
        # rather than adding anything. A session draws from one class, so
        # two classes holding the same word can never collide in a contest.
        #
        # coalesce, because class_number is nullable and Postgres treats
        # NULLs as distinct: without it, a word with no class could be added
        # again and again, each row invisible to the duplicate check.
        #
        # This is also what makes PT-048's "rejected rows, each with a
        # reason" implementable: without a constraint there is nothing to
        # reject against.
        # ... and `scope`, because a session draws from one class *and one
        # contest*. ELEPHANT is a Class 1 state word in the audio round and
        # may also be a Class 1 national word in the phonetic round; those
        # two can never meet, because no session runs both contests. The
        # same spelling twice in one class in the *same* contest is still
        # blocked, which is the collision a session can actually see.
        Index(
            "uq_words_word_active",
            text("lower(word)"),
            text("coalesce(class_number, 0)"),
            "scope",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
        ),
        # Sync reads `WHERE version > ? ORDER BY version`, on every examiner
        # launch and every 60-second status poll. The busiest query here.
        Index("ix_words_version", "version"),
        # The order the portal's table is read in. Without it Postgres sorted
        # all 12,618 rows on every request and kept twenty -- page 1 as much
        # as page 631, which is why numbered pages were not actually getting
        # slower with depth the way the offset ceiling assumed. `id` is here
        # because `Sorting` appends it as the tiebreaker; a btree reads
        # backwards, so this serves Word A-Z and Word Z-A both.
        Index(
            "ix_words_word_id",
            "word",
            "id",
            postgresql_where=text("deleted_at IS NULL"),
        ),
        # The list screen filters on these before it sorts.
        Index(
            "ix_words_level_scope",
            "level",
            "scope",
            postgresql_where=text("deleted_at IS NULL"),
        ),
        # Session setup draws on (class, level, scope) together, so the class
        # leads: it is the column that narrows the list the most.
        Index(
            "ix_words_class_level_scope",
            "class_number",
            "level",
            "scope",
            postgresql_where=text("deleted_at IS NULL"),
        ),
        # Trigram, per DEVELOPMENT.md section 4. `q` searches with ILIKE
        # '%term%', and a leading wildcard defeats a btree index entirely --
        # these are the indexes that make the search box usable at 10k words.
        Index(
            "ix_words_word_trgm",
            "word",
            postgresql_using="gin",
            postgresql_ops={"word": "gin_trgm_ops"},
        ),
        Index(
            "ix_words_meaning_trgm",
            "meaning",
            postgresql_using="gin",
            postgresql_ops={"meaning": "gin_trgm_ops"},
        ),
    )

    word: Mapped[str] = mapped_column(String(MAX_WORD_LENGTH), nullable=False)
    # Nullable: a word can be added before anyone has written its meaning,
    # and Level 1 never shows one. Level 2 does, which the service checks.
    meaning: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The national contest's first round shows this instead of playing the
    # word: the student reads the transcription and spells what it says.
    #
    # Nullable because only that round uses it. Not a pronunciation guide
    # for the synthesiser -- that is a separate field doing a separate job,
    # read by the examiner's voice rather than shown to the student.
    phonetic: Mapped[str | None] = mapped_column(String(MAX_PHONETIC_LENGTH), nullable=True)
    level: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    # Nullable, and deliberately not backfilled with a guess. Every word that
    # existed before classes were introduced has no class, and a word with no
    # class is never drawn -- which is visible and fixable, where inventing
    # "class 1" would quietly put the wrong words in front of a child.
    class_number: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    scope: Mapped[str] = mapped_column(String(16), nullable=False)

    # Set by the trigger on insert and on every update. FetchedValue tells
    # SQLAlchemy to read it back rather than assume it knows -- without it,
    # `word.version` is None after a create and stale after an edit, and the
    # response would carry a version the examiner then syncs against.
    version: Mapped[int] = mapped_column(
        BigInteger,
        server_default=FetchedValue(),
        server_onupdate=FetchedValue(),
        nullable=False,
    )

    # PT-039 fills these. The object is named by its own hash, so a
    # regenerated clip is a new key and no cache anywhere serves the old one.
    audio_key: Mapped[str | None] = mapped_column(String(512), nullable=True)
    #: SHA-256 of the MP3. The examiner verifies its download against this:
    #: a half-written file plays as silence in front of a room of children.
    audio_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    audio_generated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    @property
    def has_audio(self) -> bool:
        return self.audio_key is not None

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<Word {self.word} L{self.level} {self.scope}>"


#: The trigger body, kept beside the model it enforces.
#:
#: Written as CREATE OR REPLACE so a later migration can change it without
#: dropping the trigger that calls it.
VERSION_TRIGGER_SQL = f"""
CREATE OR REPLACE FUNCTION words_set_version() RETURNS trigger AS $$
BEGIN
    NEW.version := nextval('{VERSION_SEQUENCE}');
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
"""

VERSION_TRIGGER_ATTACH_SQL = """
CREATE TRIGGER words_version
    BEFORE INSERT OR UPDATE ON words
    FOR EACH ROW EXECUTE FUNCTION words_set_version();
"""

# Attached to the table's DDL so that `Base.metadata.create_all` produces the
# same schema the migration does.
#
# Without this the test suite -- which builds its schema with create_all, see
# tests/conftest.py -- would have the table but neither the sequence nor the
# trigger, and `version` would be NULL on every insert. The suite would fail
# loudly, which is the good case; the bad one is a future fixture that works
# around it and leaves the tests passing against a schema production does not
# have.
event.listen(
    Word.__table__,
    "after_create",
    DDL(f"CREATE SEQUENCE IF NOT EXISTS {VERSION_SEQUENCE} AS bigint START WITH 1"),
)
event.listen(Word.__table__, "after_create", DDL(VERSION_TRIGGER_SQL))
event.listen(Word.__table__, "after_create", DDL(VERSION_TRIGGER_ATTACH_SQL))

# The trigger goes with the table; these two do not.
event.listen(Word.__table__, "after_drop", DDL("DROP FUNCTION IF EXISTS words_set_version()"))
event.listen(Word.__table__, "after_drop", DDL(f"DROP SEQUENCE IF EXISTS {VERSION_SEQUENCE}"))


__all__ = [
    "LEVELS",
    "MAX_MEANING_LENGTH",
    "MAX_WORD_LENGTH",
    "POOL_FOR",
    "VERSION_SEQUENCE",
    "VERSION_TRIGGER_ATTACH_SQL",
    "VERSION_TRIGGER_SQL",
    "Scope",
    "Word",
]
