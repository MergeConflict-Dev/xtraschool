"""drop the judge role

Revision ID: 0021_drop_judge
Revises: 0020_intake
Created: 2026-11-20 10:00:00.000000

The client keeps four portal roles: Admin, Organiser, Evaluator, Viewer.
Examiner stays as the desktop app's own role. Judge goes: an Evaluator
already does the human check it existed for.

A Judge grant becomes a Viewer grant, not an Evaluator one. Viewer is the
lesser of the two, so nobody gains a right in the move; an administrator
can raise anyone who needs more. Where the person already holds Viewer at
the same scope, the Judge grant is simply deleted, because the partial
unique indexes would refuse a second copy.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0021_drop_judge"
down_revision: str | None = "0020_intake"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CHECK = "ck_role_grants_role_is_known"
NOW = ("admin", "organiser", "evaluator", "viewer", "examiner")
BEFORE = ("admin", "organiser", "evaluator", "judge", "viewer", "examiner")


def _check(roles: tuple[str, ...]) -> str:
    return "role IN (" + ", ".join(f"'{role}'" for role in roles) + ")"


def _replace_check(roles: tuple[str, ...]) -> None:
    # 0006 named the constraint without op.f, so the naming convention
    # prefixed it twice; the one made here has the intended name. Drop
    # either, so this runs the same on every database.
    for name in (f"ck_role_grants_{CHECK}", CHECK):
        op.execute(f"ALTER TABLE role_grants DROP CONSTRAINT IF EXISTS {name}")
    op.create_check_constraint(op.f(CHECK), "role_grants", _check(roles))


def upgrade() -> None:
    op.execute(
        """
        DELETE FROM role_grants AS j
        USING role_grants AS v
        WHERE j.role = 'judge'
          AND v.role = 'viewer'
          AND v.user_id = j.user_id
          AND v.evaluation_id IS NOT DISTINCT FROM j.evaluation_id
        """
    )
    op.execute("UPDATE role_grants SET role = 'viewer', updated_at = now() WHERE role = 'judge'")
    _replace_check(NOW)


def downgrade() -> None:
    # The grants moved to Viewer stay there: nothing records which they were.
    _replace_check(BEFORE)
