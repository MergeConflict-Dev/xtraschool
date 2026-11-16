"""an index for the organiser's sessions report

Revision ID: 0011_exam_sessions_started_index
Revises: 0010_word_unique_per_class
Created: 2026-11-16 11:00:00.000000

`exam_sessions` was given one index, `(examiner_id, started_at)`, and the
model said why: "an examiner's own list, newest first, is the only way these
are read." That was true when the only reader was the laptop.

PT-043 adds the other reader. An organiser's report lists every examiner's
sessions in date order, and a composite index prefixed by `examiner_id`
cannot serve a query that does not filter on one -- Postgres falls back to
sorting the whole table. Harmless at ten sessions and not at a season's
worth across a state.

`id` is in the key because `paginate` adds a mandatory id tiebreaker, so the
cursor predicate is on the pair `(started_at, id)` rather than on the date
alone. Without it the index covers the ordering but not the seek, and every
page after the first re-sorts.

Ascending, though the report reads newest first: Postgres scans an index
backwards at the same cost, so a DESC index would buy nothing and would have
to be remembered by anyone adding an ascending query later.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0011_exam_sessions_started_index"
down_revision: str | None = "0010_word_unique_per_class"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(
        "ix_exam_sessions_started_id",
        "exam_sessions",
        ["started_at", "id"],
    )


def downgrade() -> None:
    op.drop_index("ix_exam_sessions_started_id", table_name="exam_sessions")
