"""evaluations, their bookmarks, and the grant foreign key SH-014 promised

Revision ID: 0016_evaluations
Revises: 0015_exam_sessions_started_index
Created: 2026-11-18 13:19:45.019408

The contest record (PT-003). Everything in the Evaluation module keys on it:
students, folders, entries, scoring runs, results and audit lines.

Three things are worth reading before changing this.

**The CHECK constraints are the design, not decoration.** A theme belongs to
a drawing contest and nothing else; a status and its timestamp cannot
disagree. Both are enforced here rather than in the service because the
service is not the only writer -- an import, a backfill or a fix applied in
psql goes around it.

**The name is unique per year, among contests that are not archived.** Two
rows called "Handwriting 2026" are a mis-click, and the second is found a
week later with half the sheets in it. Archiving frees the name again.

**`role_grants.evaluation_id` finally gets its foreign key.** SH-014 left
the column unconstrained with a comment saying PT-003 would add it, because
a constraint cannot reference a table that does not exist. Any scoped grant
written before now points at an evaluation that was never created -- the
table is new -- so those rows are deleted first. They authorised nothing:
`load_roles` only consults a scoped grant when a route names that same
evaluation, and no route could ever have named one.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0016_evaluations"
down_revision: str | None = "0015_exam_sessions_started_index"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "evaluations",
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("year", sa.SmallInteger(), nullable=False),
        sa.Column("module", sa.String(length=16), nullable=False),
        sa.Column("theme", sa.String(length=200), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=16), server_default="open", nullable=False),
        sa.Column("finalised_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by_id", sa.UUID(), nullable=True),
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
            "(status = 'archived') = (archived_at IS NOT NULL)",
            name=op.f("ck_evaluations_archived_at_matches_status"),
        ),
        sa.CheckConstraint(
            "(status = 'finalised') = (finalised_at IS NOT NULL)",
            name=op.f("ck_evaluations_finalised_at_matches_status"),
        ),
        sa.CheckConstraint(
            "module IN ('handwriting', 'drawing')", name=op.f("ck_evaluations_module_is_known")
        ),
        sa.CheckConstraint(
            "name = btrim(name) AND name <> ''", name=op.f("ck_evaluations_name_is_trimmed")
        ),
        sa.CheckConstraint(
            "status IN ('open', 'finalised', 'archived')",
            name=op.f("ck_evaluations_status_is_known"),
        ),
        sa.CheckConstraint(
            "theme IS NULL OR module = 'drawing'", name=op.f("ck_evaluations_theme_is_for_drawing")
        ),
        sa.CheckConstraint(
            "year BETWEEN 2000 AND 2100", name=op.f("ck_evaluations_year_is_plausible")
        ),
        sa.ForeignKeyConstraint(
            ["created_by_id"],
            ["users.id"],
            name=op.f("fk_evaluations_created_by_id_users"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_evaluations")),
    )
    op.create_index("ix_evaluations_created_id", "evaluations", ["created_at", "id"], unique=False)
    op.create_index(
        "uq_evaluations_name_year_active",
        "evaluations",
        [sa.literal_column("lower(name)"), "year"],
        unique=True,
        postgresql_where=sa.text("status <> 'archived'"),
    )
    op.create_table(
        "evaluation_bookmarks",
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("evaluation_id", sa.UUID(), nullable=False),
        sa.Column("pinned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_opened_at", sa.DateTime(timezone=True), nullable=True),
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
            name=op.f("fk_evaluation_bookmarks_evaluation_id_evaluations"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_evaluation_bookmarks_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", "evaluation_id", name=op.f("pk_evaluation_bookmarks")),
    )
    # Orphans first, or the constraint cannot be created. See the note at
    # the top: a scoped grant could only ever have been written through
    # PT-001's PUT /users/{id}/grants with an invented id, and it has never
    # been able to authorise anything.
    op.execute(
        "DELETE FROM role_grants WHERE evaluation_id IS NOT NULL "
        "AND evaluation_id NOT IN (SELECT id FROM evaluations)"
    )
    op.create_foreign_key(
        op.f("fk_role_grants_evaluation_id_evaluations"),
        "role_grants",
        "evaluations",
        ["evaluation_id"],
        ["id"],
        ondelete="CASCADE",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_role_grants_evaluation_id_evaluations"), "role_grants", type_="foreignkey"
    )
    op.drop_table("evaluation_bookmarks")
    op.drop_index(
        "uq_evaluations_name_year_active",
        table_name="evaluations",
        postgresql_where=sa.text("status <> 'archived'"),
    )
    op.drop_index("ix_evaluations_created_id", table_name="evaluations")
    op.drop_table("evaluations")
