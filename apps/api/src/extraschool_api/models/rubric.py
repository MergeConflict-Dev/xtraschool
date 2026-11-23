"""Question papers, their rubric versions, and AI marks (PT-017, PT-019).

* **rubrics** -- one question paper of a contest and what it is marked on.
  A drawing contest sets different papers to different classes (crayons for
  LKG, water colour for Classes VII-VIII, acrylic for IX-XII), each with its
  own criteria and total, so a contest has several. Each covers a set of
  classes, and a class is on one paper only: that is how a student's sheet
  finds the rubric it is marked on.
* **rubric_versions** -- the paper's criteria at one point in time. A
  version that has marked a sheet is never edited again; saving a change
  makes the next version, and the sheets marked on the old one are "stale"
  until marked again. That is how a mark can always be traced to the exact
  rubric that produced it.
* **ai_results** -- one marking of one submission on one rubric version.
  Never two for the same pair, so a re-run cannot mark a sheet twice; the
  scorer's reply is kept as it came, because "why did it give 12?" is asked
  long after the run.

Classes are stored as numbers (LKG -2, UKG -1, Class I 1 ... Class XII 12),
not as the master's text, so "VII" and "7" in two schools' masters are the
same class.
"""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey

MAX_PAPER_NAME = 80


class Rubric(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "rubrics"
    __table_args__ = (
        CheckConstraint("name = btrim(name) AND name <> ''", name="name_is_trimmed"),
        CheckConstraint("cardinality(classes) >= 1", name="has_classes"),
        Index("uq_rubrics_evaluation_name", "evaluation_id", text("lower(name)"), unique=True),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(MAX_PAPER_NAME), nullable=False)
    classes: Mapped[list[int]] = mapped_column(ARRAY(SmallInteger), nullable=False)
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)


class RubricVersion(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "rubric_versions"
    __table_args__ = (
        UniqueConstraint("rubric_id", "version", name="uq_rubric_versions_rubric_version"),
        CheckConstraint("version >= 1", name="version_is_positive"),
        Index("ix_rubric_versions_evaluation", "evaluation_id"),
    )

    rubric_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("rubrics.id", ondelete="CASCADE"), nullable=False
    )
    #: Repeated from the paper so a contest's marks can be counted in one join.
    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    #: [{"key", "name", "max", "guide"}]
    criteria: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
    saved_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )


class AiResult(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "ai_results"
    __table_args__ = (
        UniqueConstraint("entry_id", "rubric_version_id", name="uq_ai_results_entry_version"),
        Index("ix_ai_results_evaluation_version", "evaluation_id", "rubric_version_id"),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    entry_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("entries.id", ondelete="CASCADE"), nullable=False
    )
    #: RESTRICT: a version that has marked a sheet cannot be deleted from
    #: under its marks.
    rubric_version_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("rubric_versions.id", ondelete="RESTRICT"), nullable=False
    )
    #: "fake" until the real model is switched on; then the provider and the
    #: exact model string, so a mark says what produced it.
    provider: Mapped[str] = mapped_column(String(40), nullable=False)
    model: Mapped[str] = mapped_column(String(120), nullable=False)
    #: {criterion key: {"mark": "1.500", "reason": "..."}}
    marks: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    total: Mapped[Decimal] = mapped_column(Numeric(8, 3), nullable=False)
    flags: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    note: Mapped[str | None] = mapped_column(Text, default=None)
    raw_reply: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
