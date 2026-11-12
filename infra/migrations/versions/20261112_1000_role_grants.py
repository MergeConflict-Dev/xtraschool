"""role_grants: who may do what, and where (SH-014)

Revision ID: 0006_role_grants
Revises: 0005_email
Created: 2026-11-12 10:00:00.000000

`(user, role, evaluation_id|null)`, where null means every evaluation.

Two partial unique indexes rather than one UNIQUE constraint, because in
Postgres NULLs are distinct: `UNIQUE (user_id, role, evaluation_id)` accepts
the same global grant twice, and revoking it once would then leave it in
force -- a privilege that survives being taken away, which is the worst
shape a permissions bug can have.

No foreign key on `evaluation_id`. The `evaluations` table arrives with
PT-003 and a constraint cannot reference a table that does not exist yet;
PT-003 adds it. Until then the column is unenforced by the database, which
is stated here rather than left to be discovered.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006_role_grants"
down_revision: str | None = "0005_email"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ROLES = ("admin", "organiser", "evaluator", "judge", "viewer", "examiner")


def upgrade() -> None:
    op.create_table(
        "role_grants",
        sa.Column(
            "id",
            sa.dialects.postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("user_id", sa.dialects.postgresql.UUID(as_uuid=True), nullable=False),
        # VARCHAR + CHECK rather than a Postgres ENUM: adding a value to an
        # ENUM needs a migration and removing one is not possible at all,
        # and these are decided by the requirements spec rather than by the
        # database.
        sa.Column(
            "role",
            sa.String(length=20),
            nullable=False,
        ),
        sa.Column("evaluation_id", sa.dialects.postgresql.UUID(as_uuid=True), nullable=True),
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
        sa.PrimaryKeyConstraint("id", name="pk_role_grants"),
        # Grants die with the account. Unlike an audit line, a grant is not a
        # record of what happened -- it is a live permission.
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_role_grants_user_id_users",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "role IN (" + ", ".join(f"'{role}'" for role in ROLES) + ")",
            name="ck_role_grants_role_is_known",
        ),
    )

    op.create_index(
        "uq_role_grants_global",
        "role_grants",
        ["user_id", "role"],
        unique=True,
        postgresql_where=sa.text("evaluation_id IS NULL"),
    )
    op.create_index(
        "uq_role_grants_scoped",
        "role_grants",
        ["user_id", "role", "evaluation_id"],
        unique=True,
        postgresql_where=sa.text("evaluation_id IS NOT NULL"),
    )
    # The lookup every authorised request makes.
    op.create_index("ix_role_grants_user_id", "role_grants", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_role_grants_user_id", table_name="role_grants")
    op.drop_index("uq_role_grants_scoped", table_name="role_grants")
    op.drop_index("uq_role_grants_global", table_name="role_grants")
    op.drop_table("role_grants")
