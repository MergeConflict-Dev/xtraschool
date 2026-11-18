"""A contest, and the thing everything else in the module belongs to (PT-003).

One row is one contest: "Drawing 2026 — My Village", "Handwriting 2026".
Students, folders, entries, scoring runs, results and audit lines all key on
it, which is why this table comes before all of them.

It is a *small* table, and that shapes it. A handful of contests a year, not
thousands of rows -- so the elaborate partial indexing `words` needed would
be cargo. One index for the order the list is read in, and nothing else
until a query is measured and found wanting.

**Status is the truth; the timestamps record when it last changed.**
`finalised_at` is cleared on reopen rather than kept as history. The history
of who finalised a contest and when belongs in the audit log (SH-015), not
in a column that would then disagree with `status` -- and a CHECK that ties
the two together is worth more than a breadcrumb that cannot be trusted.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Text,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey


class Module(StrEnum):
    """Which contest this is. Stored as text, so never rename one."""

    HANDWRITING = "handwriting"
    DRAWING = "drawing"


class EvaluationStatus(StrEnum):
    """Where a contest is in its life.

    Three, not four. A `draft` status was considered and left out: nothing
    could move a contest off it until PT-006 loads a student master, and a
    status with no exit is a trap rather than a state. PT-005 creates an
    evaluation together with its master, so a contest is open from the
    moment it exists.

    `archived` and `finalised` are different facts and both are needed.
    Finalised means the marks are final and results may be published.
    Archived means nobody is working on it any more -- which can be true of
    a contest that was abandoned half way and never finalised at all.
    """

    OPEN = "open"
    FINALISED = "finalised"
    ARCHIVED = "archived"


#: A sanity range, not a policy. It catches a year typed as 226 or 20226,
#: which is the mistake that actually happens in a form.
MIN_YEAR = 2000
MAX_YEAR = 2100

MAX_NAME = 160
MAX_THEME = 200


class Evaluation(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "evaluations"
    __table_args__ = (
        CheckConstraint("module IN ('handwriting', 'drawing')", name="module_is_known"),
        CheckConstraint("status IN ('open', 'finalised', 'archived')", name="status_is_known"),
        CheckConstraint(f"year BETWEEN {MIN_YEAR} AND {MAX_YEAR}", name="year_is_plausible"),
        # Stored trimmed and never empty, like `words.word`. A name of three
        # spaces passes every length check and is unfindable afterwards.
        CheckConstraint("name = btrim(name) AND name <> ''", name="name_is_trimmed"),
        # A theme is the drawing brief -- "My Village". Handwriting has a
        # passage instead, which lives with the rubric. Enforced rather than
        # left to the form, because the form is not the only writer: an
        # import or a fix in psql would otherwise leave a handwriting
        # contest carrying a brief that nothing displays.
        CheckConstraint("theme IS NULL OR module = 'drawing'", name="theme_is_for_drawing"),
        # The status and its timestamp cannot disagree. Reopen clears the
        # timestamp, which is what keeps this true.
        CheckConstraint(
            "(status = 'finalised') = (finalised_at IS NOT NULL)",
            name="finalised_at_matches_status",
        ),
        CheckConstraint(
            "(status = 'archived') = (archived_at IS NOT NULL)",
            name="archived_at_matches_status",
        ),
        # One contest of a name per year. Two rows called "Handwriting 2026"
        # are a mis-click, and the second one is found by somebody a week
        # later with half the sheets in it. Archived rows are excluded so a
        # name can be reused after a contest is put away -- and so that
        # archiving a mistake frees the name immediately.
        Index(
            "uq_evaluations_name_year_active",
            text("lower(name)"),
            "year",
            unique=True,
            postgresql_where=text("status <> 'archived'"),
        ),
        # The order the list is read in. `id` because `Sorting` appends it as
        # the tiebreaker, and a btree reads backwards, so this serves newest
        # first and oldest first both.
        Index("ix_evaluations_created_id", "created_at", "id"),
    )

    name: Mapped[str] = mapped_column(String(MAX_NAME), nullable=False)
    year: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    module: Mapped[str] = mapped_column(String(16), nullable=False)
    #: The drawing brief. Null for handwriting, and optional for drawing --
    #: a contest can be set up before anybody has decided the theme.
    theme: Mapped[str | None] = mapped_column(String(MAX_THEME), default=None)
    description: Mapped[str | None] = mapped_column(Text, default=None)

    status: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default=EvaluationStatus.OPEN.value
    )
    finalised_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)

    #: Who made it. ON DELETE SET NULL rather than CASCADE: removing a user
    #: must never take a contest and its children with it, and PT-001's
    #: delete is soft anyway, so this fires only for a row removed by hand.
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )


class EvaluationBookmark(Base, Timestamped):
    """What one person has pinned, and when they last opened it.

    PT-003's acceptance asks for "pinned/recent per user". Both are facts
    about a (person, contest) pair, so they are one row rather than two
    tables -- pinning something you have opened should not write a second
    row, and "recent" is a timestamp, not a list to maintain.

    Deliberately not named `user_evaluations`: that reads like a grant, and
    `role_grants` is the table that decides what somebody may do. This one
    decides nothing. A pin on a contest you cannot see shows you nothing.
    """

    __tablename__ = "evaluation_bookmarks"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("evaluations.id", ondelete="CASCADE"),
        primary_key=True,
    )
    #: Null means "not pinned". A row can exist for recency alone.
    pinned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    last_opened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
