"""a phonetic spelling, and a spelling key that allows one word per contest

Revision ID: 0014_word_phonetic
Revises: 0013_retire_both_scope
Created: 2026-11-18 10:00:00.000000

The national contest's first round is not the state contest's first round
with a different pool. The student is shown a phonetic transcription and
spells the word from it; nothing is played. So a word used in that round
carries something no other word needs -- the transcription itself -- and
`phonetic` is where it goes.

Nullable, because only that round uses it. A constraint requiring one for
every national Level 1 word belongs here in spirit, but the data arrives
later and a constraint that cannot yet be satisfied is a migration that
cannot be deployed. It comes with the real set.

The unique key has to widen, and this is the part that would have bitten
---------------------------------------------------------------------

`uq_words_word_active` is unique on `(lower(word), class)`. Migration 0010
narrowed it to that on purpose, so each class could keep its own ABANDON
with its own meaning, and its reasoning was:

    A session draws from exactly one class, so two classes holding the same
    spelling can never collide in a contest.

That is still true and still the right test -- it has simply gained a
dimension. A session now draws from exactly one class **and one contest**,
so the key becomes `(lower(word), class, scope)`.

Without this, the phonetic set could not be imported at all. It overlaps the
existing list by design: ELEPHANT is a Class 1 state word in the audio round
and can also be a Class 1 national word in the phonetic round. Under the old
key that second row is a duplicate and every overlapping spelling is
rejected -- which would arrive as a wall of rejected rows with no obvious
cause, days after this column was added and nowhere near it.

Still blocked, and deliberately: the same spelling twice in one class *in
the same contest*. That is the collision a session can actually see.

Rebuilt rather than altered -- Postgres has no ALTER INDEX for this. The old
one is dropped first because creating the new one alongside it would not
fail, but leaving both would leave the narrow rule in force and make this
migration a no-op in practice. The gap is inside the transaction.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014_word_phonetic"
down_revision: str | None = "0013_retire_both_scope"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("words", sa.Column("phonetic", sa.String(length=200), nullable=True))

    op.drop_index("uq_words_word_active", table_name="words")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_words_word_active
            ON words (lower(word), coalesce(class_number, 0), scope)
            WHERE deleted_at IS NULL
        """
    )


def downgrade() -> None:
    """Reversible only while no class holds the same spelling in both contests.

    Going back narrows the key, so a word that is legitimately in the audio
    round and the phonetic round becomes a duplicate of itself. The CREATE
    then fails and the whole transaction rolls back -- loudly, which is the
    right outcome. The alternative is a migration choosing which contest's
    copy of a word to delete, and that is not a decision a migration gets to
    make on its own.
    """
    op.drop_index("uq_words_word_active", table_name="words")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_words_word_active
            ON words (lower(word), coalesce(class_number, 0))
            WHERE deleted_at IS NULL
        """
    )
    op.drop_column("words", "phonetic")
