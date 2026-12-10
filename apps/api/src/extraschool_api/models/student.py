"""A student in a contest, as the client's master sheet names them (PT-006).

One row per student per contest. The same child entered for Drawing and for
Handwriting is two rows, because the client's sheet gives them two
registration numbers (ADD1001 and ADW1001) and every later step -- labels,
uploads, marks, results -- is per contest.

**The registration number is the identity.** It is what the client already
writes on everything, what the QR label carries, and what a re-uploaded
master is matched on. Unique per contest, case-insensitively, because
"adw1001" typed by hand is the same student.

**Every field from the sheet is kept**, including the coordinator, rather
than only what the folder tree needs. Labels are printed per coordinator as
well as per state and school (a coordinator's bundle arrives on its own),
and the QR carries every field except the coordinator's mobile.
"""

from __future__ import annotations

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Index, String, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey

MAX_REG_NO = 40
MAX_NAME = 160
MAX_CLASS_LABEL = 40
MAX_SCHOOL = 200
MAX_STATE = 80
MAX_COORDINATOR = 120


class Student(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "students"
    __table_args__ = (
        CheckConstraint("reg_no = btrim(reg_no) AND reg_no <> ''", name="reg_no_is_trimmed"),
        CheckConstraint("name = btrim(name) AND name <> ''", name="name_is_trimmed"),
        # Digits only, or nothing. The importer cleans "+91 75388 16556" and
        # 7538816556.0 down to ten digits and leaves a value it cannot read
        # as null with a warning, so a wrong number is never printed.
        CheckConstraint(
            "coordinator_mobile IS NULL OR coordinator_mobile ~ '^[0-9]{10}$'",
            name="coordinator_mobile_is_ten_digits",
        ),
        Index(
            "uq_students_evaluation_reg_no",
            "evaluation_id",
            text("lower(reg_no)"),
            unique=True,
        ),
        # The students of one folder: the count on the tree, the students
        # screen filtered to a class, labels printed for a section.
        Index("ix_students_evaluation_folder", "evaluation_id", "folder_id"),
        # Trigram, for global search (PT-034) and the students screen's own
        # box: both match '%term%', which no btree index can serve.
        Index(
            "ix_students_name_trgm",
            "name",
            postgresql_using="gin",
            postgresql_ops={"name": "gin_trgm_ops"},
        ),
        Index(
            "ix_students_reg_no_trgm",
            "reg_no",
            postgresql_using="gin",
            postgresql_ops={"reg_no": "gin_trgm_ops"},
        ),
        Index(
            "ix_students_school_trgm",
            "school",
            postgresql_using="gin",
            postgresql_ops={"school": "gin_trgm_ops"},
        ),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evaluations.id", ondelete="CASCADE"), nullable=False
    )
    #: The deepest folder the sheet placed them in: the section, or the class
    #: when the sheet gives no section. RESTRICT, so a folder holding
    #: students cannot be deleted out from under them.
    folder_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("folders.id", ondelete="RESTRICT"), nullable=False
    )

    reg_no: Mapped[str] = mapped_column(String(MAX_REG_NO), nullable=False)
    name: Mapped[str] = mapped_column(String(MAX_NAME), nullable=False)
    #: As the sheet wrote it ("I - A1", "LKG A1"), kept because it is what the
    #: school will recognise on a label. `grade` and `section` are what was
    #: read out of it.
    class_label: Mapped[str] = mapped_column(String(MAX_CLASS_LABEL), nullable=False)
    grade: Mapped[str] = mapped_column(String(MAX_CLASS_LABEL), nullable=False)
    section: Mapped[str | None] = mapped_column(String(MAX_CLASS_LABEL), default=None)
    school: Mapped[str] = mapped_column(String(MAX_SCHOOL), nullable=False)
    state: Mapped[str] = mapped_column(String(MAX_STATE), nullable=False)
    coordinator: Mapped[str | None] = mapped_column(String(MAX_COORDINATOR), default=None)
    coordinator_mobile: Mapped[str | None] = mapped_column(String(10), default=None)
