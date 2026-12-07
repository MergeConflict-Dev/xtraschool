"""marking runs and their items

Revision ID: 0023_scoring_runs
Revises: 0022_rubrics

PT-022. Two new tables and nothing else touched, so it is safe on a
database already holding a season's data. A run is one batch -- one press of
*Evaluate next n*; its items are the submissions it set out to mark.
Created: 2026-11-23 19:37:53.907152
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0023_scoring_runs"
down_revision: str | None = "0022_rubrics"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "scoring_runs",
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("folder_id", sa.UUID(), nullable=True),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("total", sa.Integer(), nullable=False),
        sa.Column("scored", sa.Integer(), nullable=False),
        sa.Column("failed", sa.Integer(), nullable=False),
        sa.Column("sheets", sa.Integer(), nullable=False),
        sa.Column("quoted_usd", sa.Numeric(precision=10, scale=4), nullable=False),
        sa.Column("cost_usd", sa.Numeric(precision=10, scale=4), nullable=False),
        sa.Column("provider", sa.String(length=40), nullable=False),
        sa.Column("model", sa.String(length=120), nullable=False),
        sa.Column("started_by", sa.UUID(), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stop_reason", sa.Text(), nullable=True),
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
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
        sa.CheckConstraint(
            "kind IN ('pending', 'stale')", name=op.f("ck_scoring_runs_kind_is_known")
        ),
        sa.CheckConstraint(
            "status IN ('running', 'done', 'stopped')", name=op.f("ck_scoring_runs_status_is_known")
        ),
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_scoring_runs_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["folder_id"],
            ["folders.id"],
            name=op.f("fk_scoring_runs_folder_id_folders"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["started_by"],
            ["users.id"],
            name=op.f("fk_scoring_runs_started_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_scoring_runs")),
    )
    op.create_index(
        "ix_scoring_runs_evaluation_created",
        "scoring_runs",
        ["evaluation_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "uq_scoring_runs_one_running",
        "scoring_runs",
        ["evaluation_id"],
        unique=True,
        postgresql_where=sa.text("status = 'running'"),
    )
    op.create_table(
        "scoring_run_items",
        sa.Column("run_id", sa.UUID(), nullable=False),
        sa.Column("entry_id", sa.UUID(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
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
        sa.CheckConstraint(
            "status IN ('pending', 'scored', 'failed')",
            name=op.f("ck_scoring_run_items_status_is_known"),
        ),
        sa.ForeignKeyConstraint(
            ["entry_id"],
            ["entries.id"],
            name=op.f("fk_scoring_run_items_entry_id_entries"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["scoring_runs.id"],
            name=op.f("fk_scoring_run_items_run_id_scoring_runs"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_scoring_run_items")),
        sa.UniqueConstraint("run_id", "entry_id", name="uq_scoring_run_items_run_entry"),
    )
    op.create_index(
        "ix_scoring_run_items_run_status", "scoring_run_items", ["run_id", "status"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_scoring_run_items_run_status", table_name="scoring_run_items")
    op.drop_table("scoring_run_items")
    op.drop_index(
        "uq_scoring_runs_one_running",
        table_name="scoring_runs",
        postgresql_where=sa.text("status = 'running'"),
    )
    op.drop_index("ix_scoring_runs_evaluation_created", table_name="scoring_runs")
    op.drop_table("scoring_runs")
