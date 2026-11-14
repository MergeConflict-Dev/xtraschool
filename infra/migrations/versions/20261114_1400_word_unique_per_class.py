"""a word's spelling is unique per class, not across the whole list

Revision ID: 0010_word_unique_per_class
Revises: 0009_sessions_and_word_class
Created: 2026-11-14 14:00:00.000000

`uq_words_word_active` was unique on `lower(word)` alone. That predates
classes and assumed one national list.

The word banks are a book per class, and the common words appear in several
of them with their own wording: fifty words are in both the Class 1 and
Class 2 handbooks, and ABANDON is "the action of giving up completely" in
one and "to leave a place, thing, or person" in the other. Under the old
index, importing the second book did not add those fifty -- it matched the
Class 1 rows, moved them to Class 2 and overwrote their meanings, so the
Class 1 pool silently shrank. Caught by a dry run before it reached a
database, and it would have repeated for every class from 3 to 12.

A session draws from exactly one class, so two classes holding the same
spelling can never collide in a contest.

`coalesce(class_number, 0)` rather than the bare column, because the column
is nullable and Postgres treats NULLs as distinct: a plain composite index
would let a word with no class be inserted any number of times, each copy
invisible to the duplicate check. 0 is outside the 1..12 the check
constraint allows, so it cannot collide with a real class.

The index is rebuilt, not altered -- Postgres has no ALTER INDEX for this.
Creating the new one first would fail wherever two classes already share a
word, which is exactly the state this migration exists to allow, so the old
one is dropped first. The gap is inside the transaction.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0010_word_unique_per_class"
down_revision: str | None = "0009_sessions_and_word_class"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_index("uq_words_word_active", table_name="words")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_words_word_active
            ON words (lower(word), coalesce(class_number, 0))
            WHERE deleted_at IS NULL
        """
    )


def downgrade() -> None:
    """Reversible only while no two classes share a spelling.

    Going back narrows the key, so rows that are legitimately distinct under
    the new index become duplicates under the old one. The CREATE then fails
    and the transaction rolls back -- loudly, which is the right outcome:
    the alternative is choosing which class's copy of a word to delete, and
    a migration must not make that decision on its own.
    """
    op.drop_index("uq_words_word_active", table_name="words")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_words_word_active
            ON words (lower(word))
            WHERE deleted_at IS NULL
        """
    )
