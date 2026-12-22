"""A marking run: sheets sent to the scorer as one batch (PT-022).

Pressing *Evaluate 120 pending* makes one run. The run fixes its list of
submissions when it starts -- one `ScoringRunItem` each -- so its progress is
"34 of 120" against a number that does not move, and a sheet uploaded while
it is going waits for the next run rather than stretching this one.

The work itself is a chain of `score_run` tasks, a chunk of items each, the
same shape as `read_batch`. Stopping a run is a status: the next item checks
it and the chain ends there. Items not reached stay `pending`, and their
submissions are still waiting to be marked, so the next run picks them up.

One run at a time per contest: a partial unique index, so two organisers
pressing the button together get one run and one "a run is going" rather
than two runs marking the same sheets.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey


class RunKind(StrEnum):
    #: Submissions with no marks yet.
    PENDING = "pending"
    #: Submissions marked on an earlier version of their paper.
    STALE = "stale"
    #: Marked submissions a person chose to have marked again, strictly.
    REVALUATE = "revaluate"
    #: One submission marked from its row ("Mark now", "Re-evaluate"). Kept
    #: as a run so every sheet sent to the AI is on the bill; not listed.
    ONE = "one"


class RunStatus(StrEnum):
    RUNNING = "running"
    DONE = "done"
    #: By a person, or by the spend cap; `stop_reason` says which.
    STOPPED = "stopped"


class ItemStatus(StrEnum):
    PENDING = "pending"
    SCORED = "scored"
    FAILED = "failed"


class ScoringRun(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "scoring_runs"
    __table_args__ = (
        CheckConstraint("kind IN ('pending', 'stale', 'revaluate', 'one')", name="kind_is_known"),
        CheckConstraint("status IN ('running', 'done', 'stopped')", name="status_is_known"),
        Index(
            "uq_scoring_runs_one_running",
            "evaluation_id",
            unique=True,
            postgresql_where=text("status = 'running'"),
        ),
        Index("ix_scoring_runs_evaluation_created", "evaluation_id", "created_at"),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    #: The folder it was started on; null for the whole contest.
    folder_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("folders.id", ondelete="SET NULL"), default=None
    )
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default=RunStatus.RUNNING.value)
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    scored: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    #: Pages in the batch, and what they were quoted at when it started --
    #: the figure the organiser agreed to, kept beside what was spent.
    sheets: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    quoted_usd: Mapped[Decimal] = mapped_column(
        Numeric(10, 4), nullable=False, default=Decimal("0")
    )
    #: What the scorer charged for this run's pages, in US dollars (the
    #: currency the model is billed in).
    cost_usd: Mapped[Decimal] = mapped_column(Numeric(10, 4), nullable=False, default=Decimal("0"))
    provider: Mapped[str] = mapped_column(String(40), nullable=False)
    model: Mapped[str] = mapped_column(String(120), nullable=False)
    started_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    stop_reason: Mapped[str | None] = mapped_column(Text, default=None)


class ScoringRunItem(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "scoring_run_items"
    __table_args__ = (
        UniqueConstraint("run_id", "entry_id", name="uq_scoring_run_items_run_entry"),
        CheckConstraint("status IN ('pending', 'scored', 'failed')", name="status_is_known"),
        Index("ix_scoring_run_items_run_status", "run_id", "status"),
    )

    run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("scoring_runs.id", ondelete="CASCADE"), nullable=False
    )
    #: CASCADE: a submission deleted mid-run simply drops out of it.
    entry_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("entries.id", ondelete="CASCADE"), nullable=False
    )
    status: Mapped[str] = mapped_column(
        String(10), nullable=False, default=ItemStatus.PENDING.value
    )
    #: Why it could not be marked, in words an organiser can act on.
    error: Mapped[str | None] = mapped_column(Text, default=None)


__all__ = ["ItemStatus", "RunKind", "RunStatus", "ScoringRun", "ScoringRunItem"]
