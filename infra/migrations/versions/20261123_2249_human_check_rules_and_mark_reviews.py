"""human check rules and mark reviews

Revision ID: 0024_human_check
Revises: 0023_scoring_runs

PT-024. Two new tables and nothing else touched, so it is safe on a
database already holding a season's data: the rule for which marks a person
checks, and every decision made about them.
Created: 2026-11-23 22:49:28.988673
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0024_human_check"
down_revision: str | None = "0023_scoring_runs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "human_check_rules",
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("top_n", sa.SmallInteger(), nullable=False),
        sa.Column("top_scope", sa.String(length=10), nullable=False),
        sa.Column("include_flagged", sa.Boolean(), nullable=False),
        sa.Column("sample_pct", sa.SmallInteger(), nullable=False),
        sa.Column("updated_by", sa.UUID(), nullable=True),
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
            "top_scope IN ('class', 'state', 'overall')",
            name=op.f("ck_human_check_rules_top_scope_is_known"),
        ),
        sa.CheckConstraint(
            "sample_pct BETWEEN 0 AND 100", name=op.f("ck_human_check_rules_sample_pct_in_range")
        ),
        sa.CheckConstraint(
            "top_n BETWEEN 0 AND 1000", name=op.f("ck_human_check_rules_top_n_in_range")
        ),
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_human_check_rules_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["updated_by"],
            ["users.id"],
            name=op.f("fk_human_check_rules_updated_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("evaluation_id", name=op.f("pk_human_check_rules")),
    )
    op.create_table(
        "mark_reviews",
        sa.Column("seq", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("entry_id", sa.UUID(), nullable=False),
        sa.Column("ai_result_id", sa.UUID(), nullable=False),
        sa.Column("action", sa.String(length=10), nullable=False),
        sa.Column("marks", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("total", sa.Numeric(precision=8, scale=3), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("by_id", sa.UUID(), nullable=True),
        sa.Column("bulk_id", sa.UUID(), nullable=True),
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
            "(action = 'changed') = (marks IS NOT NULL AND total IS NOT NULL)",
            name=op.f("ck_mark_reviews_marks_only_when_changed"),
        ),
        sa.CheckConstraint(
            "action IN ('accepted', 'changed', 'flagged', 'confirmed')",
            name=op.f("ck_mark_reviews_action_is_known"),
        ),
        sa.ForeignKeyConstraint(
            ["ai_result_id"],
            ["ai_results.id"],
            name=op.f("fk_mark_reviews_ai_result_id_ai_results"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["by_id"], ["users.id"], name=op.f("fk_mark_reviews_by_id_users"), ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["entry_id"],
            ["entries.id"],
            name=op.f("fk_mark_reviews_entry_id_entries"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_mark_reviews_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_mark_reviews")),
        sa.UniqueConstraint("seq", name=op.f("uq_mark_reviews_seq")),
    )
    op.create_index("ix_mark_reviews_entry", "mark_reviews", ["entry_id"], unique=False)
    op.create_index(
        "ix_mark_reviews_evaluation_bulk",
        "mark_reviews",
        ["evaluation_id", "bulk_id"],
        unique=False,
    )
    op.create_index(
        "ix_mark_reviews_result_seq", "mark_reviews", ["ai_result_id", "seq"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_mark_reviews_result_seq", table_name="mark_reviews")
    op.drop_index("ix_mark_reviews_evaluation_bulk", table_name="mark_reviews")
    op.drop_index("ix_mark_reviews_entry", table_name="mark_reviews")
    op.drop_table("mark_reviews")
    op.drop_table("human_check_rules")
