"""student search indexes

Revision ID: 0027_student_search_indexes
Revises: 0026_app_settings

Trigram GIN indexes on the three things a person types to find a student --
name, registration number and school -- for global search (PT-034). Each is
matched with ILIKE '%term%', which a btree index cannot serve; pg_trgm has
been installed since the baseline for exactly this.

Plain CREATE INDEX, not CONCURRENTLY: Alembic runs each migration in a
transaction, which CONCURRENTLY refuses, and the table is small enough that
the write lock lasts well under a second.
Created: 2026-12-08 11:00:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0027_student_search_indexes"
down_revision: str | None = "0026_app_settings"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = ("name", "reg_no", "school")


def upgrade() -> None:
    for column in COLUMNS:
        op.execute(
            sa.text(
                f"CREATE INDEX ix_students_{column}_trgm ON students "
                f"USING gin ({column} gin_trgm_ops)"
            )
        )


def downgrade() -> None:
    for column in COLUMNS:
        op.execute(sa.text(f"DROP INDEX IF EXISTS ix_students_{column}_trgm"))
