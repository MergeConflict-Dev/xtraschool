"""The human check: who looks at which marks, and what they decided (PT-024).

* **human_check_rules** -- one per contest: which marked submissions a
  person must look at. The top N of each class (or state, or the whole
  contest), everything the AI flagged, and a random sample. Prizes go to the
  top, so the top is where a wrong mark costs most; the sample is how anyone
  can say the rest were checked at all.
* **mark_reviews** -- every decision a person made about one AI marking:
  accepted it, changed it (with the new marks and why), flagged it for the
  organiser, or confirmed it in bulk. Rows are only ever added, so the
  newest row is the decision and the older ones are its history. A review
  belongs to one AI result -- one marking on one paper version -- so
  re-marking a sheet on a new version leaves it to be checked again rather
  than carrying a decision made about different marks.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Identity,
    Index,
    Numeric,
    SmallInteger,
    String,
    Text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey


class TopScope(StrEnum):
    CLASS = "class"
    STATE = "state"
    OVERALL = "overall"


class ReviewAction(StrEnum):
    ACCEPTED = "accepted"
    CHANGED = "changed"
    FLAGGED = "flagged"
    #: Accepted without being looked at: *Confirm AI marks* on everything
    #: outside the check.
    CONFIRMED = "confirmed"


DEFAULT_TOP_N = 10
DEFAULT_SAMPLE_PCT = 5
MAX_TOP_N = 1000


class HumanCheckRule(Base, Timestamped):
    __tablename__ = "human_check_rules"
    __table_args__ = (
        CheckConstraint(f"top_n BETWEEN 0 AND {MAX_TOP_N}", name="top_n_in_range"),
        CheckConstraint("sample_pct BETWEEN 0 AND 100", name="sample_pct_in_range"),
        CheckConstraint("top_scope IN ('class', 'state', 'overall')", name="top_scope_is_known"),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), primary_key=True
    )
    top_n: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=DEFAULT_TOP_N)
    top_scope: Mapped[str] = mapped_column(String(10), nullable=False, default=TopScope.CLASS.value)
    include_flagged: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sample_pct: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=DEFAULT_SAMPLE_PCT
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )


class MarkReview(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "mark_reviews"
    __table_args__ = (
        CheckConstraint(
            "action IN ('accepted', 'changed', 'flagged', 'confirmed')", name="action_is_known"
        ),
        # A change carries the marks it changed to; nothing else does.
        CheckConstraint(
            "(action = 'changed') = (marks IS NOT NULL AND total IS NOT NULL)",
            name="marks_only_when_changed",
        ),
        Index("ix_mark_reviews_result_seq", "ai_result_id", "seq"),
        Index("ix_mark_reviews_entry", "entry_id"),
        Index("ix_mark_reviews_evaluation_bulk", "evaluation_id", "bulk_id"),
    )

    #: The order decisions were made in. A timestamp is not enough: every
    #: row of one bulk insert has the same one.
    seq: Mapped[int] = mapped_column(BigInteger, Identity(), nullable=False, unique=True)
    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    entry_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("entries.id", ondelete="CASCADE"), nullable=False
    )
    ai_result_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_results.id", ondelete="CASCADE"), nullable=False
    )
    action: Mapped[str] = mapped_column(String(10), nullable=False)
    #: {criterion key: "1.500"} -- only for a change.
    marks: Mapped[dict[str, Any] | None] = mapped_column(JSONB, default=None)
    total: Mapped[Decimal | None] = mapped_column(Numeric(8, 3), default=None)
    #: Why the marks differ from the AI's, or what the organiser should look at.
    reason: Mapped[str | None] = mapped_column(Text, default=None)
    by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )
    #: Shared by every row of one *Accept all* or *Confirm AI marks*, so the
    #: press is one decision in the history, not thousands.
    bulk_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), default=None)
