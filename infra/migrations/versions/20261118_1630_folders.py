"""the tree a contest is organised by


Revision ID: 0017_folders
Revises: 0016_evaluations
State -> Class, built from the student master (PT-006) and used to address
everything after it: entries belong to a folder, a scoring run takes a
subtree, results and reports are per folder.

Materialised text path rather than ltree, which DEVELOPMENT.md section 4
leaves open. ltree fits better on paper but is an extension, and a prefix
match on a btree answers the one subtree query this product makes.

Created: 2026-11-18 16:30:40.672842
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017_folders"
down_revision: str | None = "0016_evaluations"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "folders",
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("parent_id", sa.UUID(), nullable=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("path", sa.String(length=512), nullable=False),
        sa.Column("depth", sa.SmallInteger(), nullable=False),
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
        sa.CheckConstraint("kind IN ('state', 'class')", name=op.f("ck_folders_kind_is_known")),
        sa.CheckConstraint(
            "name = btrim(name) AND name <> ''", name=op.f("ck_folders_name_is_trimmed")
        ),
        sa.CheckConstraint(
            "path LIKE '/%%' AND path LIKE '%%/'", name=op.f("ck_folders_path_is_separator_wrapped")
        ),
        sa.CheckConstraint("depth >= 0", name=op.f("ck_folders_depth_is_not_negative")),
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_folders_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["parent_id"],
            ["folders.id"],
            name=op.f("fk_folders_parent_id_folders"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_folders")),
    )
    op.create_index(
        "ix_folders_evaluation_path", "folders", ["evaluation_id", "path"], unique=False
    )
    op.create_index(
        "uq_folders_sibling_name",
        "folders",
        [
            "evaluation_id",
            sa.literal_column("coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid)"),
            sa.literal_column("lower(name)"),
        ],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_folders_sibling_name", table_name="folders")
    op.drop_index("ix_folders_evaluation_path", table_name="folders")
    op.drop_table("folders")
