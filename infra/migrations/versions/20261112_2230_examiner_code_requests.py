"""examiner code request log (PT-041)

Revision ID: 0008_examiner_code_requests
Revises: 0007_examiner_auth
Created: 2026-11-12 21:28:46.919018

One row per request for a sign-in code, by address.

The throttle must answer the same for an address with an account and one
without, or a 429 becomes a way of asking whether a particular teacher has
an examiner account here. That cannot be keyed on the issued code, because
an unknown address never gets one -- hence a row per request instead.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008_examiner_code_requests"
down_revision: str | None = "0007_examiner_auth"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "examiner_code_requests",
        sa.Column("address", sa.String(length=320), nullable=False),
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
        sa.PrimaryKeyConstraint("id", name=op.f("pk_examiner_code_requests")),
    )
    op.create_index(
        "ix_examiner_code_requests_address",
        "examiner_code_requests",
        ["address", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_examiner_code_requests_address", table_name="examiner_code_requests")
    op.drop_table("examiner_code_requests")
