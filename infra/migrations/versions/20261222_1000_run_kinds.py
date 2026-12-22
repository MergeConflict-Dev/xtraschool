"""scoring runs: a strict re-evaluation, and one sheet marked from its row

Revision ID: 0028_run_kinds
Revises: 0027_student_search_indexes
Created: 2026-12-22 10:00:00.000000

Two new kinds of scoring run. `revaluate` is a batch of marked sheets a
person chose to have marked again, under the strict instructions. `one` is a
single sheet marked from its row -- "Mark now" or "Re-evaluate" -- recorded
as a run of one so that what it cost is counted in the contest's spend.

Only the check constraint changes; no row is touched. The downgrade fails if
a run of either new kind exists, which is the point: dropping them would
lose part of the bill.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0028_run_kinds"
down_revision: str | None = "0027_student_search_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD = "kind IN ('pending', 'stale')"
_NEW = "kind IN ('pending', 'stale', 'revaluate', 'one')"


def upgrade() -> None:
    op.drop_constraint("kind_is_known", "scoring_runs", type_="check")
    op.create_check_constraint("kind_is_known", "scoring_runs", _NEW)


def downgrade() -> None:
    op.drop_constraint("kind_is_known", "scoring_runs", type_="check")
    op.create_check_constraint("kind_is_known", "scoring_runs", _OLD)
