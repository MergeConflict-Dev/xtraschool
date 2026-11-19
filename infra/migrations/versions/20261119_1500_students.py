"""students, and the two folder levels the master sheet needs

Revision ID: 0018_students
Revises: 0017_folders

The client's master sheet places a student by state, school, class and
section, so the folder tree gains `school` and `section` kinds, and a
`sort_key` so that classes sort LKG, UKG, I, II … XII rather than by name.

`students` holds one row per student per contest, identified by the
registration number the client already uses.

Created: 2026-11-19 15:00:00
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018_students"
down_revision: str | None = "0017_folders"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(op.f("ck_folders_kind_is_known"), "folders", type_="check")
    op.create_check_constraint(
        op.f("ck_folders_kind_is_known"),
        "folders",
        "kind IN ('state', 'school', 'class', 'section')",
    )
    op.add_column(
        "folders",
        sa.Column("sort_key", sa.SmallInteger(), server_default=sa.text("0"), nullable=False),
    )

    op.create_table(
        "students",
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("folder_id", sa.UUID(), nullable=False),
        sa.Column("reg_no", sa.String(length=40), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("class_label", sa.String(length=40), nullable=False),
        sa.Column("grade", sa.String(length=40), nullable=False),
        sa.Column("section", sa.String(length=40), nullable=True),
        sa.Column("school", sa.String(length=200), nullable=False),
        sa.Column("state", sa.String(length=80), nullable=False),
        sa.Column("coordinator", sa.String(length=120), nullable=True),
        sa.Column("coordinator_mobile", sa.String(length=10), nullable=True),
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
            "reg_no = btrim(reg_no) AND reg_no <> ''", name=op.f("ck_students_reg_no_is_trimmed")
        ),
        sa.CheckConstraint(
            "name = btrim(name) AND name <> ''", name=op.f("ck_students_name_is_trimmed")
        ),
        sa.CheckConstraint(
            "coordinator_mobile IS NULL OR coordinator_mobile ~ '^[0-9]{10}$'",
            name=op.f("ck_students_coordinator_mobile_is_ten_digits"),
        ),
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_students_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["folder_id"],
            ["folders.id"],
            name=op.f("fk_students_folder_id_folders"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_students")),
    )
    op.create_index(
        "ix_students_evaluation_folder", "students", ["evaluation_id", "folder_id"], unique=False
    )
    op.create_index(
        "uq_students_evaluation_reg_no",
        "students",
        ["evaluation_id", sa.literal_column("lower(reg_no)")],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_students_evaluation_reg_no", table_name="students")
    op.drop_index("ix_students_evaluation_folder", table_name="students")
    op.drop_table("students")
    op.drop_column("folders", "sort_key")
    op.drop_constraint(op.f("ck_folders_kind_is_known"), "folders", type_="check")
    # A downgrade with school or section folders still present fails here,
    # which is correct: silently relabelling them would corrupt the tree.
    op.create_check_constraint(
        op.f("ck_folders_kind_is_known"), "folders", "kind IN ('state', 'class')"
    )
