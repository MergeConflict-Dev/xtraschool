"""Scanned sheets, from upload to submission (PT-012, ADR 0011).

Three tables, one per thing a person talks about:

* **upload_batches** -- one file the operator uploaded. Since December 2026
  that is one student's sheets, named with their register number, and the
  name decides whose they are (`match_by = "filename"`). Before, it was a
  school's bundle scanned in one go, whose pages were matched by their QR
  labels (`"qr"`); the PDF's page order *is* the scan order, which is what
  made grouping by position safe.
* **sheets** -- one page of that PDF, what was read off it, and where it
  went. Every page gets a row, readable or not, so a batch can always
  account for all of its pages.
* **entries** -- one student's submission: the sheet with their code and,
  for handwriting, the uncoded sheets that followed it.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey


class BatchStatus(StrEnum):
    #: Created; the browser is sending the PDF straight to storage.
    AWAITING_UPLOAD = "awaiting_upload"
    #: Uploaded; the reader has been queued.
    QUEUED = "queued"
    READING = "reading"
    DONE = "done"
    FAILED = "failed"


class MatchBy(StrEnum):
    """How an upload's pages were given to students."""

    #: A scanned bundle, matched page by page by QR labels. Uploads made
    #: before December 2026, when the client stopped printing labels.
    QR = "qr"
    #: One student's file, matched by its name: their register number.
    FILENAME = "filename"
    #: Sheets uploaded from a student's row: a person chose whose they are.
    ROW = "row"


class Reading(StrEnum):
    """What the page's QR code said."""

    #: Our code, and the REG NO is a student of this contest.
    MATCHED = "matched"
    #: No QR found. A handwriting continuation sheet, or an unreadable label.
    NO_CODE = "no_code"
    #: Our code, but nobody in this contest's master has that REG NO.
    UNKNOWN_STUDENT = "unknown_student"
    #: A QR code that is not one of ours.
    FOREIGN = "foreign"


class UploadBatch(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "upload_batches"
    __table_args__ = (
        CheckConstraint(
            "status IN ('awaiting_upload', 'queued', 'reading', 'done', 'failed')",
            name="status_is_known",
        ),
        CheckConstraint("match_by IN ('qr', 'filename', 'row')", name="match_by_is_known"),
        Index("ix_upload_batches_evaluation_created", "evaluation_id", "created_at"),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )
    filename: Mapped[str] = mapped_column(String(200), nullable=False)
    match_by: Mapped[str] = mapped_column(
        String(10), nullable=False, default=MatchBy.QR.value, server_default=MatchBy.QR.value
    )
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default=BatchStatus.AWAITING_UPLOAD.value
    )
    #: Known once the reader has opened the PDF.
    pages: Mapped[int | None] = mapped_column(Integer, default=None)
    pages_read: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    matched: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    no_code: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    unknown_student: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    foreign: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    #: Uncoded pages that joined the submission before them (handwriting).
    attached: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    #: Why a failed batch failed, in words for the operator.
    error: Mapped[str | None] = mapped_column(Text, default=None)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)


class Entry(Base, UUIDPrimaryKey, Timestamped):
    """One student's submission in one contest."""

    __tablename__ = "entries"
    __table_args__ = (
        Index("ix_entries_evaluation_student", "evaluation_id", "student_id"),
        Index("ix_entries_evaluation_folder", "evaluation_id", "folder_id"),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    student_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("students.id", ondelete="RESTRICT"), nullable=False
    )
    #: The student's folder when the entry was made, so a folder's entries
    #: are one index read rather than a join through students.
    folder_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("folders.id", ondelete="RESTRICT"), nullable=False
    )
    batch_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("upload_batches.id", ondelete="CASCADE"), nullable=False
    )
    sheet_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    #: The same student already had an entry when this one was read: the
    #: sheet scanned twice, or two children given one label. Reconcile
    #: (PT-015) decides which to keep; neither is dropped here.
    duplicate: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class Sheet(Base, UUIDPrimaryKey, Timestamped):
    """One page of one uploaded PDF."""

    __tablename__ = "sheets"
    __table_args__ = (
        UniqueConstraint("batch_id", "page_number", name="uq_sheets_batch_page"),
        CheckConstraint(
            "reading IN ('matched', 'no_code', 'unknown_student', 'foreign')",
            name="reading_is_known",
        ),
        CheckConstraint("page_number >= 1", name="page_number_is_positive"),
        Index("ix_sheets_evaluation_reading", "evaluation_id", "reading"),
        Index("ix_sheets_entry", "entry_id"),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    batch_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("upload_batches.id", ondelete="CASCADE"), nullable=False
    )
    #: 1-based, as a PDF viewer numbers it.
    page_number: Mapped[int] = mapped_column(Integer, nullable=False)
    image_key: Mapped[str] = mapped_column(String(300), nullable=False)
    thumb_key: Mapped[str] = mapped_column(String(300), nullable=False)
    reading: Mapped[str] = mapped_column(String(20), nullable=False)
    #: What the QR said, verbatim, when there was one. Kept for the
    #: reconcile screen: "a code was read, and it said this".
    qr_text: Mapped[str | None] = mapped_column(String(500), default=None)
    reg_no: Mapped[str | None] = mapped_column(String(40), default=None)
    student_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("students.id", ondelete="SET NULL"), default=None
    )
    #: Null for a sheet that belongs to nobody yet: no code and nothing open
    #: before it, or a code nobody matches. Those go to reconcile.
    entry_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("entries.id", ondelete="SET NULL"), default=None
    )
    #: How the sheet joined its entry: by its own code, by following a coded
    #: sheet in the scan (ADR 0011), by its file's name ("filename"), or by a
    #: person. Shown at human check, because following is a guess and a
    #: person should see that it was one.
    joined_by: Mapped[str | None] = mapped_column(String(10), default=None)
