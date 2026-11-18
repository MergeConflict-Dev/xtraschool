"""`(user, role, evaluation_id|null)` — what someone may do, and where.

DEVELOPMENT.md section 3.3. A row grants one role, either on one evaluation
or everywhere; `evaluation_id IS NULL` is the second case.

Why a table rather than a column on `users`: rights differ per evaluation.
Someone is an Evaluator on this year's handwriting contest and a Viewer on
last year's, and a district running three contests at once is the normal
case rather than the exotic one. A column would have to be unlearned the
first time that happened.
"""

from __future__ import annotations

import uuid

from sqlalchemy import Enum as SQLEnum
from sqlalchemy import ForeignKey, Index, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey
from extraschool_api.security.permissions import Role


class RoleGrant(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "role_grants"
    __table_args__ = (
        # Two partial indexes rather than one unique constraint, because in
        # Postgres NULLs are distinct: a plain UNIQUE(user_id, role,
        # evaluation_id) would happily accept the same global grant twice,
        # and then revoking it once would leave it in force.
        Index(
            "uq_role_grants_global",
            "user_id",
            "role",
            unique=True,
            postgresql_where=text("evaluation_id IS NULL"),
        ),
        Index(
            "uq_role_grants_scoped",
            "user_id",
            "role",
            "evaluation_id",
            unique=True,
            postgresql_where=text("evaluation_id IS NOT NULL"),
        ),
        # The lookup every authorised request makes: all of one user's
        # grants, in one query.
        Index("ix_role_grants_user_id", "user_id"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        # Grants die with the account. Unlike the audit log, a grant is not
        # a record of what happened -- it is a live permission, and keeping
        # one whose holder has gone is how a deleted account comes back to
        # life if its id is ever reused.
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )

    role: Mapped[Role] = mapped_column(
        # native_enum=False: a Postgres ENUM type needs a migration to add a
        # value and cannot drop one at all, and these are decided by the
        # requirements spec rather than by the database. A short VARCHAR
        # with a CHECK gives the same safety and can be changed.
        SQLEnum(Role, native_enum=False, length=20, values_callable=lambda e: [m.value for m in e]),
        nullable=False,
    )

    #: Null means every evaluation, present and future.
    #:
    #: The foreign key arrived with PT-003, as this comment used to promise:
    #: `evaluations` did not exist when SH-014 wrote the column, and a
    #: constraint cannot reference a table that is not there. CASCADE
    #: because a grant scoped to a contest that has been deleted authorises
    #: nothing and is left behind to confuse the next person reading the
    #: table. Deleting an evaluation is a hard delete done by hand -- the
    #: product archives rather than deletes -- so this fires rarely and
    #: should be tidy when it does.
    evaluation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("evaluations.id", ondelete="CASCADE"),
        nullable=True,
    )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        where = self.evaluation_id or "everywhere"
        return f"<RoleGrant {self.role} on {where}>"


__all__ = ["RoleGrant"]
