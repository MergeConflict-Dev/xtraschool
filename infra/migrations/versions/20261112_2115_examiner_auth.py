"""examiner devices, otp codes and rotating sessions (PT-041)

Revision ID: 0007_examiner_auth
Revises: 0006_role_grants
Created: 2026-11-12 21:15:00.000000

Three tables for the half of sign-in that is not a password (ADR 0003).

`examiner_devices` is what makes "revoke that laptop" possible, and the
unique index on (user_id, client_id) is what makes registering idempotent:
the same machine signing in twice is one row, so an examiner who signs in
every Saturday does not leave an organiser scrolling through a year of
identical entries looking for the one that went missing.

`examiner_otp_codes` stores a hash, not the code. Six digits are guessable
in a way a 256-bit token is not, which is what `attempts` is for: three
wrong tries burn the code, and getting a new one is rate limited to one a
minute.

`examiner_sessions` holds both tokens of one link in a rotating chain.
`family_id` is the chain. Presenting a refresh token whose row is already
revoked means two copies are in play, so the whole family goes -- which is
only expressible because the family is a column rather than an inference.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007_examiner_auth"
down_revision: str | None = "0006_role_grants"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "examiner_devices",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("client_id", sa.String(length=128), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("platform", sa.String(length=100), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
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
            ["user_id"],
            ["users.id"],
            name=op.f("fk_examiner_devices_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_examiner_devices")),
    )
    op.create_index("ix_examiner_devices_user_id", "examiner_devices", ["user_id"], unique=False)
    op.create_index(
        "uq_examiner_devices_user_client", "examiner_devices", ["user_id", "client_id"], unique=True
    )
    op.create_table(
        "examiner_otp_codes",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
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
            ["user_id"],
            ["users.id"],
            name=op.f("fk_examiner_otp_codes_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_examiner_otp_codes")),
    )
    op.create_index(
        "ix_examiner_otp_codes_user_id", "examiner_otp_codes", ["user_id"], unique=False
    )
    op.create_table(
        "examiner_sessions",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("device_id", sa.UUID(), nullable=False),
        sa.Column("family_id", sa.UUID(), nullable=False),
        sa.Column("access_token_hash", sa.String(length=64), nullable=False),
        sa.Column("access_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("refresh_token_hash", sa.String(length=64), nullable=False),
        sa.Column("refresh_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_reason", sa.String(length=32), nullable=True),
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
            ["device_id"],
            ["examiner_devices.id"],
            name=op.f("fk_examiner_sessions_device_id_examiner_devices"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_examiner_sessions_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_examiner_sessions")),
    )
    op.create_index(
        "ix_examiner_sessions_family_id", "examiner_sessions", ["family_id"], unique=False
    )
    op.create_index("ix_examiner_sessions_user_id", "examiner_sessions", ["user_id"], unique=False)
    op.create_index(
        "uq_examiner_sessions_access", "examiner_sessions", ["access_token_hash"], unique=True
    )
    op.create_index(
        "uq_examiner_sessions_refresh", "examiner_sessions", ["refresh_token_hash"], unique=True
    )


def downgrade() -> None:
    op.drop_index("uq_examiner_sessions_refresh", table_name="examiner_sessions")
    op.drop_index("uq_examiner_sessions_access", table_name="examiner_sessions")
    op.drop_index("ix_examiner_sessions_user_id", table_name="examiner_sessions")
    op.drop_index("ix_examiner_sessions_family_id", table_name="examiner_sessions")
    op.drop_table("examiner_sessions")
    op.drop_index("ix_examiner_otp_codes_user_id", table_name="examiner_otp_codes")
    op.drop_table("examiner_otp_codes")
    op.drop_index("uq_examiner_devices_user_client", table_name="examiner_devices")
    op.drop_index("ix_examiner_devices_user_id", table_name="examiner_devices")
    op.drop_table("examiner_devices")
