"""words, with the sync version sequence and its trigger (PT-038)

Revision ID: 0003_words
Revises: 0002_auth
Created: 2026-11-10 22:00:00.000000

Three things here are not autogenerate's work and are the parts worth
reviewing.

**The sequence and the trigger.** `words.version` is the contract the
examiner app's delta sync rests on: `GET /examiner/sync?since=<version>`
promises every change since that version. A trigger keeps that promise
whoever does the writing -- the API, PT-048's bulk import, a backfill in a
later migration, or somebody fixing a typo in psql. Setting it in Python
would have to be remembered in each of those, and the one that forgot would
not fail; it would leave a word on every examiner's laptop that the portal
believes it has already delivered.

It fires BEFORE INSERT OR UPDATE, so a soft delete -- which is an UPDATE
setting deleted_at -- bumps the version too. That is what tells an examiner
to stop drawing a withdrawn word. A hard delete would leave the row simply
absent from the delta, which is indistinguishable from "unchanged".

**`uq_words_word_active`** is unique on lower(word) only WHERE deleted_at IS
NULL, so a withdrawn word releases its spelling and can be re-added. It spans
levels deliberately: the same word at Level 1 and Level 2 would be drawn
twice in a session by an examiner who moved between them, and the child would
be asked to spell it again.

**The two GIN trigram indexes.** `?q=` searches with ILIKE '%term%' and a
leading wildcard cannot use a btree index at all. pg_trgm is installed by the
baseline migration; these are what make the search box usable once the list
is real.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003_words"
down_revision: str | None = "0002_auth"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

VERSION_SEQUENCE = "words_version_seq"


def upgrade() -> None:
    # Created before the table: the trigger function references it by name,
    # and the first insert would fail on a sequence that does not exist.
    op.execute(sa.text(f"CREATE SEQUENCE {VERSION_SEQUENCE} AS bigint START WITH 1"))

    op.create_table(
        "words",
        sa.Column("word", sa.String(length=100), nullable=False),
        sa.Column("meaning", sa.Text(), nullable=True),
        sa.Column("level", sa.SmallInteger(), nullable=False),
        sa.Column("scope", sa.String(length=16), nullable=False),
        # No server_default: the trigger fills it, and a BEFORE trigger runs
        # before the NOT NULL check, so the column is never actually null.
        sa.Column("version", sa.BigInteger(), nullable=False),
        sa.Column("audio_key", sa.String(length=512), nullable=True),
        sa.Column("audio_hash", sa.String(length=64), nullable=True),
        sa.Column("audio_generated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.CheckConstraint("level IN (1, 2)", name=op.f("ck_words_level_is_1_or_2")),
        sa.CheckConstraint(
            "scope IN ('national', 'state', 'both')", name=op.f("ck_words_scope_is_known")
        ),
        sa.CheckConstraint(
            "word = btrim(word) AND word <> ''", name=op.f("ck_words_word_is_trimmed")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_words")),
    )

    op.create_index("ix_words_version", "words", ["version"], unique=False)
    op.create_index(
        "ix_words_level_scope",
        "words",
        ["level", "scope"],
        unique=False,
        postgresql_where=sa.text("deleted_at IS NULL"),
    )
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX uq_words_word_active ON words (lower(word)) "
            "WHERE deleted_at IS NULL"
        )
    )
    op.execute(
        sa.text("CREATE INDEX ix_words_word_trgm ON words USING gin (word gin_trgm_ops)")
    )
    op.execute(
        sa.text("CREATE INDEX ix_words_meaning_trgm ON words USING gin (meaning gin_trgm_ops)")
    )

    op.execute(
        sa.text(
            """
            CREATE OR REPLACE FUNCTION words_set_version() RETURNS trigger AS $$
            BEGIN
                NEW.version := nextval('words_version_seq');
                RETURN NEW;
            END;
            $$ LANGUAGE plpgsql;
            """
        )
    )
    op.execute(
        sa.text(
            """
            CREATE TRIGGER words_version
                BEFORE INSERT OR UPDATE ON words
                FOR EACH ROW EXECUTE FUNCTION words_set_version();
            """
        )
    )


def downgrade() -> None:
    # The trigger goes with the table; the function and the sequence do not,
    # so both are dropped by name.
    op.drop_table("words")
    op.execute(sa.text("DROP FUNCTION IF EXISTS words_set_version()"))
    op.execute(sa.text(f"DROP SEQUENCE IF EXISTS {VERSION_SEQUENCE}"))
