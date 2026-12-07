"""The audit log (SH-015).

One row per thing a person did that changed a contest or let its data out:
finalised it, uploaded a master, assigned a page, accepted a mark, printed
labels, downloaded the results. Written in the same transaction as the
change, so a change without its line cannot happen.

Append-only, and the database says so: a trigger refuses UPDATE and DELETE
on this table, whoever asks (migration 0025). A contest is normally
archived, so its lines stay; when an Admin deletes one, its lines lose the
link (SET NULL) and nothing else, and the deletion's own line names it.

Who did it is kept twice: the account, for filtering, and the name as it
was, so a line still says who after the account is renamed or removed.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DDL, BigInteger, DateTime, ForeignKey, Identity, Index, String, event, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base


class AuditLine(Base):
    __tablename__ = "audit_log"
    __table_args__ = (
        Index("ix_audit_log_evaluation_at", "evaluation_id", "at"),
        Index("ix_audit_log_actor_at", "actor_id", "at"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    #: Null for the system: a scoring task, a migration.
    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )
    actor_name: Mapped[str] = mapped_column(String(200), nullable=False)
    #: Null for a line about the platform rather than a contest.
    evaluation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="SET NULL"), default=None
    )
    #: Dotted, stable, filterable: "contest.finalised", "sheet.assigned".
    action: Mapped[str] = mapped_column(String(60), nullable=False)
    #: What it was done to, in words a person reads: a student's name and
    #: REG NO, a paper's name, a file name.
    target: Mapped[str | None] = mapped_column(String(300), default=None)
    #: Before and after, reasons, counts: whatever the action has to say.
    detail: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    request_id: Mapped[str | None] = mapped_column(String(64), default=None)


#: Refuses any change to a line, and any delete. The one update allowed is
#: the foreign keys' own ON DELETE SET NULL, should an account or a contest
#: ever be removed: the line keeps everything it said, minus the link.
APPEND_ONLY_SQL = """
CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'audit_log is append-only: lines cannot be deleted';
  END IF;
  IF (NEW.id, NEW.at, NEW.actor_name, NEW.action, NEW.target, NEW.detail, NEW.request_id)
       IS DISTINCT FROM
     (OLD.id, OLD.at, OLD.actor_name, OLD.action, OLD.target, OLD.detail, OLD.request_id)
     OR (NEW.actor_id IS NOT NULL AND NEW.actor_id IS DISTINCT FROM OLD.actor_id)
     OR (NEW.evaluation_id IS NOT NULL AND NEW.evaluation_id IS DISTINCT FROM OLD.evaluation_id)
  THEN
    RAISE EXCEPTION 'audit_log is append-only: lines cannot be changed';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
"""

# So a schema made with create_all -- the tests' -- refuses changes too.
event.listen(AuditLine.__table__, "after_create", DDL(APPEND_ONLY_SQL))
