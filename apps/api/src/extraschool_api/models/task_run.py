"""The record of a background job having run (SH-016).

Cloud Tasks delivers **at least once**. A handler that takes 40 seconds and
then has its response lost will be retried, and the second delivery is
indistinguishable from the first. For a job that regenerates an MP3 that is
merely wasteful; for one that sends an email to a parent, or charges for
something, it is the bug people remember.

So every delivery claims a key before it does any work, and the claim is a
unique index. Two deliveries race, one inserts, the other sees the conflict
and knows the work is already in hand. This is the whole idempotency
mechanism: there is no lock, no advisory lock, and nothing to leak if an
instance disappears mid-job.

The key is the caller's to choose and should describe *the work*, not the
attempt -- `word-audio:<word id>:<hash>` and not a fresh UUID. Two different
requests that would do the same thing should collide on purpose. When no key
is given, the Cloud Tasks task name is used, which is stable across that
task's retries and unique between tasks.

Rows are kept rather than deleted on success, because "has this already
run?" is a question asked after the fact as often as during. They are small
and a cleanup job can trim them long before they matter.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from sqlalchemy import DateTime, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey

MAX_KEY_LENGTH = 200
MAX_TASK_LENGTH = 100


class TaskStatus(StrEnum):
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class TaskRun(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "task_runs"
    __table_args__ = (
        # The claim. Not partial and not scoped to a status: a key means one
        # piece of work, for all time, whatever happened to it.
        Index("uq_task_runs_key", "key", unique=True),
        # "What failed recently?" is the only query anyone runs against this
        # table by hand, and it is the one asked at the worst moment.
        Index(
            "ix_task_runs_failed",
            "created_at",
            postgresql_where=text("status = 'failed'"),
        ),
    )

    key: Mapped[str] = mapped_column(String(MAX_KEY_LENGTH), nullable=False)
    task: Mapped[str] = mapped_column(String(MAX_TASK_LENGTH), nullable=False)
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default=text("'running'")
    )
    #: What Cloud Tasks says this is, so a log line can be tied to a delivery.
    attempt: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("0"))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: The exception text, for a failure somebody is trying to understand
    #: later. Never returned to a caller -- see the 500 handler.
    error: Mapped[str | None] = mapped_column(Text, nullable=True)

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<TaskRun {self.task} {self.key} {self.status}>"


__all__ = ["MAX_KEY_LENGTH", "MAX_TASK_LENGTH", "TaskRun", "TaskStatus"]
