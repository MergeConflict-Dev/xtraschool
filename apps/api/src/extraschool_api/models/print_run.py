"""A sheet of QR labels that somebody printed (PT-010).

One row per download. Labels are printed in batches -- a state, a school, a
coordinator's bundle -- and when a school says its labels never arrived, the
first question is whether they were ever printed, by whom, and for which
filter. This answers it without anybody having to remember.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import ForeignKey, Index, Integer, SmallInteger
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey


class PrintRun(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "print_runs"
    __table_args__ = (Index("ix_print_runs_evaluation_created", "evaluation_id", "created_at"),)

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    #: SET NULL: removing a person must not remove the record that they
    #: printed something.
    printed_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )
    #: The filter as given: state, school, coordinator, folder.
    filters: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    students: Mapped[int] = mapped_column(Integer, nullable=False)
    copies: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    pages: Mapped[int] = mapped_column(Integer, nullable=False)
