"""split the word bank between the state and national contests

Revision ID: 0012_split_word_scopes
Revises: 0011_word_sort_index
Created: 2026-11-17 23:00:00.000000

Every word was marked 'both' because the list was one undivided pool. The
contests now draw differently:

    Level 1  ->  state, all of it
    Level 2  ->  half state, half national

Level 1 is a rule, not a judgement: the state contest's first round is the
audio spelling round, and every Level 1 word belongs to it. The national
contest's first round is a separate thing entirely, with its own phonetic
data, which arrives later and is not touched here.

Level 2 is split evenly **per class**, not across the list as a whole. A
session draws from exactly one class, so a global 50/50 could still leave a
single class lopsided -- and the class with forty national words is the one
that discovers it in front of a room of children.

The split is deterministic: rank by `(word, id)` within the class and
alternate. Rank, rather than random, so the same input always produces the
same division -- it can be re-derived, audited, and explained to whoever
asks why PARABLE is a state word. `id` is in the ordering because `word` is
not unique within a class once scope is in play, and a partial order would
let two runs disagree.

**Soft-deleted rows are converted too**, which is easy to miss. The check
constraint that follows in the next migration applies to every row in the
table, not just the live ones: a withdrawn word still marked 'both' would
make that migration fail, and the failure would come days later with no
obvious connection to this one.

**Only rows that are actually 'both' are touched.** A word somebody has
already set deliberately keeps what they chose. Today that is none of them,
but writing it as a conversion rather than an assignment means this cannot
quietly overwrite an editorial decision made between now and when it runs.

**Every row's `version` moves.** `words_version` is a BEFORE UPDATE trigger,
so each row gets a new number from the sequence and every examiner's next
sync pulls the whole word list rather than a trickle. That is correct -- the
scope is how a laptop decides what to draw, and a laptop that has not heard
about the split would run the old pool all evening. It is a one-off cost and
worth stating so nobody reads the sync traffic as a fault.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0012_split_word_scopes"
down_revision: str | None = "0011_word_sort_index"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE words
           SET scope = 'state'
         WHERE scope = 'both'
           AND level = 1
        """
    )
    op.execute(
        """
        WITH ranked AS (
            SELECT id,
                   row_number() OVER (
                       PARTITION BY coalesce(class_number, 0)
                       ORDER BY word, id
                   ) AS rank
              FROM words
             WHERE scope = 'both'
               AND level = 2
        )
        UPDATE words
           SET scope = CASE WHEN ranked.rank % 2 = 1 THEN 'state' ELSE 'national' END
          FROM ranked
         WHERE words.id = ranked.id
        """
    )


def downgrade() -> None:
    """Back to one undivided pool.

    Lossy, and the loss is the whole point of the migration: which half of
    Level 2 a word was put in is exactly what this created, and going back
    discards it. Running the upgrade again reproduces the same division from
    the same words, so nothing is unrecoverable -- but any scope set by hand
    in between is lost, which is why this is a rollback step and not a
    routine one.
    """
    op.execute("UPDATE words SET scope = 'both'")
