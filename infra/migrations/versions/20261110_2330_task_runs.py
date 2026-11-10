"""task_runs: the idempotency ledger for background jobs (SH-016)

Revision ID: 0004_task_runs
Revises: 0003_words
Created: 2026-11-10 23:30:00.000000

One table, and the unique index on `key` is the entire idempotency
mechanism. Cloud Tasks delivers at least once -- a handler that takes forty
seconds and then has its response lost is retried, and the second delivery
is indistinguishable from the first. Every delivery therefore claims its key
with an INSERT ... ON CONFLICT DO NOTHING before doing any work: two racing
deliveries, one insert, and the loser knows the work is already in hand.

No lock, no advisory lock, nothing to leak if an instance disappears
mid-job. The cost is that a process which dies between the claim and the
finish leaves a row in `running` that a later delivery will refuse -- a
deliberate trade, recorded in services/tasks.py, because the alternative
rolls the claim back on every failure and turns a job that always fails into
one that never records that it did.

The partial index on failures is for the only query anyone runs against this
table by hand, which is the one asked at the worst possible moment.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004_task_runs"
down_revision: str | None = "0003_words"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "task_runs",
        sa.Column("key", sa.String(length=200), nullable=False),
        sa.Column("task", sa.String(length=100), nullable=False),
        sa.Column("status", sa.String(length=16), server_default=sa.text("'running'"), nullable=False),
        sa.Column("attempt", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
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
        sa.PrimaryKeyConstraint("id", name=op.f("pk_task_runs")),
    )
    op.create_index("uq_task_runs_key", "task_runs", ["key"], unique=True)
    op.create_index(
        "ix_task_runs_failed",
        "task_runs",
        ["created_at"],
        unique=False,
        postgresql_where=sa.text("status = 'failed'"),
    )


def downgrade() -> None:
    op.drop_table("task_runs")
