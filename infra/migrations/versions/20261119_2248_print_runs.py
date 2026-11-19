"""a log of every label sheet printed

Revision ID: 0019_print_runs
Revises: 0018_students

One row per QR label PDF downloaded (PT-010): who, for which filter, how
many students and pages. When a school says its labels never came, this
says whether they were printed.

Created: 2026-11-19 22:48:29.589369
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0019_print_runs"
down_revision: str | None = "0018_students"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "print_runs",
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("printed_by", sa.UUID(), nullable=True),
        sa.Column("filters", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("students", sa.Integer(), nullable=False),
        sa.Column("copies", sa.SmallInteger(), nullable=False),
        sa.Column("pages", sa.Integer(), nullable=False),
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
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_print_runs_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["printed_by"],
            ["users.id"],
            name=op.f("fk_print_runs_printed_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_print_runs")),
    )
    op.create_index(
        "ix_print_runs_evaluation_created",
        "print_runs",
        ["evaluation_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_print_runs_evaluation_created", table_name="print_runs")
    op.drop_table("print_runs")
