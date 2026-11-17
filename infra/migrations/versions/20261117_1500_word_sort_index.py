"""an index for the word list's sort, so no page sorts the whole table

Revision ID: 0011_word_sort_index
Revises: 0010_word_unique_per_class
Created: 2026-11-17 15:00:00.000000

The portal's word table stopped loading once the Smart Words import took the
list past 10,000 rows: numbered pages are refused above that, on the stated
grounds that "the cost of OFFSET grows with the offset".

Measured on staging at 12,618 rows, that premise turned out to be false
here. Page 1 cost 31 ms and the last page 39 ms -- flat, not growing. The
plan says why:

    Limit  (actual time=43.129..43.134 rows=20)
      ->  Sort  (actual time=41.927..42.728 rows=12020)
            Sort Key: word, id
            ->  Seq Scan on words  (actual time=0.011..3.627 rows=12618)

Every page sorts all 12,618 rows and throws away all but twenty. The offset
is not the cost; the missing index is, and page 1 pays it too. The table had
indexes for filtering (level, scope, class), for sync (version) and for
search (two trigram indexes), but none that could produce the order the list
is read in -- so Postgres sorted from scratch on every request.

`(word, id)` rather than `(word)`: `id` is the tiebreaker that `Sorting`
appends to make the order total, and without it in the index the sort is
only partly satisfied. Postgres reads a btree backwards as happily as
forwards, so this one index serves Word A-Z and Word Z-A both.

Partial on `deleted_at IS NULL`, matching every other index on this table
and the predicate every list query carries, so withdrawn rows cost nothing
to keep.

Not added: indexes for the created_at sorts. They are two of the five
options and neither is the default, so they would be an index each for a
case that loads rarely. Revisit if the table grows by another order of
magnitude.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0011_word_sort_index"
down_revision: str | None = "0010_word_unique_per_class"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE INDEX ix_words_word_id
            ON words (word, id)
            WHERE deleted_at IS NULL
        """
    )


def downgrade() -> None:
    op.drop_index("ix_words_word_id", table_name="words")
