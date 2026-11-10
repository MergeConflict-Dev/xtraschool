"""email_log and email_suppressions (SH-024)

Revision ID: 0005_email
Revises: 0004_task_runs
Created: 2026-11-11 00:10:00.000000

Two tables with different jobs.

`email_log` records every attempt, which answers two questions: the
per-address rate limit of one message a minute (DEVELOPMENT.md 3.8), and
"did it actually go?" -- which is how an examiner's phone call starts, and
to which "the code thinks so" is not an answer anybody wants at nine in the
morning before a contest.

Its index is partial on `status IN ('queued','sent')` because a refused send
must not itself start the clock. Counting skipped rows would mean one
throttled request throttles the next minute as well, and the address locks
itself out for as long as somebody keeps pressing the button.

`email_suppressions` holds addresses that must not be written to again until
a person says otherwise. Retrying a hard bounce forever is how a sending
domain's reputation is burned, and the first anyone notices is that nobody's
OTP arrives.

Both store addresses lowercased, with a CHECK rather than only a convention,
so neither the rate limit nor the suppression check can be defeated by
capitalisation -- including by a row inserted from psql.

Message bodies are deliberately absent from both. An OTP and a reset link
are the two things that must not sit in a table anyone can read long after
they stopped being useful.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005_email"
down_revision: str | None = "0004_task_runs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "email_log",
        sa.Column("address", sa.String(length=320), nullable=False),
        sa.Column("template", sa.String(length=64), nullable=False),
        sa.Column(
            "status", sa.String(length=16), server_default=sa.text("'queued'"), nullable=False
        ),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("detail", sa.Text(), nullable=True),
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
        sa.CheckConstraint("address = lower(address)", name=op.f("ck_email_log_address_is_lowercase")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_email_log")),
    )
    op.create_index(
        "ix_email_log_address_created_at",
        "email_log",
        ["address", "created_at"],
        unique=False,
        postgresql_where=sa.text("status IN ('queued', 'sent')"),
    )
    op.create_index(
        "ix_email_log_failed",
        "email_log",
        ["created_at"],
        unique=False,
        postgresql_where=sa.text("status = 'failed'"),
    )

    op.create_table(
        "email_suppressions",
        sa.Column("address", sa.String(length=320), nullable=False),
        sa.Column("reason", sa.String(length=200), nullable=False),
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
        sa.CheckConstraint(
            "address = lower(address)", name=op.f("ck_email_suppressions_address_is_lowercase")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_email_suppressions")),
    )
    op.create_index(
        "uq_email_suppressions_address", "email_suppressions", ["address"], unique=True
    )


def downgrade() -> None:
    op.drop_table("email_suppressions")
    op.drop_table("email_log")
