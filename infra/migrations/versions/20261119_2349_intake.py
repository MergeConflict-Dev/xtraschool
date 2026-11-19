"""scanned sheets, their batches and the entries they make

Revision ID: 0020_intake
Revises: 0019_print_runs

PT-012 and ADR 0011. An upload batch is one PDF, whose page order is the
scan order; a sheet is one page of it and what its QR said; an entry is
one student's submission -- the coded sheet and, for handwriting, the
uncoded sheets after it.
Created: 2026-11-19 23:49:42.215573
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0020_intake"
down_revision: str | None = "0019_print_runs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "upload_batches",
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("uploaded_by", sa.UUID(), nullable=True),
        sa.Column("filename", sa.String(length=200), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("pages", sa.Integer(), nullable=True),
        sa.Column("pages_read", sa.Integer(), nullable=False),
        sa.Column("matched", sa.Integer(), nullable=False),
        sa.Column("no_code", sa.Integer(), nullable=False),
        sa.Column("unknown_student", sa.Integer(), nullable=False),
        sa.Column("foreign", sa.Integer(), nullable=False),
        sa.Column("attached", sa.Integer(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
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
            "status IN ('awaiting_upload', 'queued', 'reading', 'done', 'failed')",
            name=op.f("ck_upload_batches_status_is_known"),
        ),
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_upload_batches_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["uploaded_by"],
            ["users.id"],
            name=op.f("fk_upload_batches_uploaded_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_upload_batches")),
    )
    op.create_index(
        "ix_upload_batches_evaluation_created",
        "upload_batches",
        ["evaluation_id", "created_at"],
        unique=False,
    )
    op.create_table(
        "entries",
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("student_id", sa.UUID(), nullable=False),
        sa.Column("folder_id", sa.UUID(), nullable=False),
        sa.Column("batch_id", sa.UUID(), nullable=False),
        sa.Column("sheet_count", sa.Integer(), nullable=False),
        sa.Column("duplicate", sa.Boolean(), nullable=False),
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
            ["batch_id"],
            ["upload_batches.id"],
            name=op.f("fk_entries_batch_id_upload_batches"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_entries_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["folder_id"],
            ["folders.id"],
            name=op.f("fk_entries_folder_id_folders"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["student_id"],
            ["students.id"],
            name=op.f("fk_entries_student_id_students"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_entries")),
    )
    op.create_index(
        "ix_entries_evaluation_folder", "entries", ["evaluation_id", "folder_id"], unique=False
    )
    op.create_index(
        "ix_entries_evaluation_student", "entries", ["evaluation_id", "student_id"], unique=False
    )
    op.create_table(
        "sheets",
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("batch_id", sa.UUID(), nullable=False),
        sa.Column("page_number", sa.Integer(), nullable=False),
        sa.Column("image_key", sa.String(length=300), nullable=False),
        sa.Column("thumb_key", sa.String(length=300), nullable=False),
        sa.Column("reading", sa.String(length=20), nullable=False),
        sa.Column("qr_text", sa.String(length=500), nullable=True),
        sa.Column("reg_no", sa.String(length=40), nullable=True),
        sa.Column("student_id", sa.UUID(), nullable=True),
        sa.Column("entry_id", sa.UUID(), nullable=True),
        sa.Column("joined_by", sa.String(length=10), nullable=True),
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
            "reading IN ('matched', 'no_code', 'unknown_student', 'foreign')",
            name=op.f("ck_sheets_reading_is_known"),
        ),
        sa.CheckConstraint("page_number >= 1", name=op.f("ck_sheets_page_number_is_positive")),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["upload_batches.id"],
            name=op.f("fk_sheets_batch_id_upload_batches"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["entry_id"],
            ["entries.id"],
            name=op.f("fk_sheets_entry_id_entries"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["evaluation_id"],
            ["evaluations.id"],
            name=op.f("fk_sheets_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["student_id"],
            ["students.id"],
            name=op.f("fk_sheets_student_id_students"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_sheets")),
        sa.UniqueConstraint("batch_id", "page_number", name="uq_sheets_batch_page"),
    )
    op.create_index("ix_sheets_entry", "sheets", ["entry_id"], unique=False)
    op.create_index(
        "ix_sheets_evaluation_reading", "sheets", ["evaluation_id", "reading"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_sheets_evaluation_reading", table_name="sheets")
    op.drop_index("ix_sheets_entry", table_name="sheets")
    op.drop_table("sheets")
    op.drop_index("ix_entries_evaluation_student", table_name="entries")
    op.drop_index("ix_entries_evaluation_folder", table_name="entries")
    op.drop_table("entries")
    op.drop_index("ix_upload_batches_evaluation_created", table_name="upload_batches")
    op.drop_table("upload_batches")
