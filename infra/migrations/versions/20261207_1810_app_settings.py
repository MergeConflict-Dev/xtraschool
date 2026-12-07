"""app settings

Revision ID: 0026_app_settings
Revises: 0025_audit_log

One new table, key and JSON value, for decisions a person makes in the
portal rather than configuration that comes from the environment. The first
is which Spell Bee scopes an examiner may run.

Nothing else is touched, and no row is seeded: an absent row means "no
decision has been made", and every reader treats that as both scopes
allowed. Seeding a default here would make a fresh environment look like
somebody had chosen it.
Created: 2026-12-07 18:10:00.000000
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0026_app_settings"
down_revision: str | None = "0025_audit_log"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "app_settings",
        sa.Column("key", sa.String(length=60), nullable=False),
        sa.Column("value", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("updated_by", sa.UUID(), nullable=True),
        sa.ForeignKeyConstraint(
            ["updated_by"],
            ["users.id"],
            name=op.f("fk_app_settings_updated_by_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_app_settings")),
    )


def downgrade() -> None:
    op.drop_table("app_settings")
