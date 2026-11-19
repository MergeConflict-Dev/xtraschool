"""The tree a contest is organised by (PT-008).

State → School → Class → Section, created from the student master
(PT-006). Everything in the
module is addressed through it: entries belong to a folder, scoring runs
take a folder subtree, results and reports are per folder, and the portal
keeps the chosen one in the URL as `?folder=`.

**Materialised path, not ltree.** DEVELOPMENT.md section 4 allows either.
ltree is the better fit on paper -- it has operators for exactly these
queries -- but it is a Postgres extension, and the baseline migration
installs three already (pg_trgm, btree_gin, uuid-ossp). A text path of ids
with a btree answers "everything under here" as a prefix match, which is the
only subtree query this product makes, and costs no extension.

**Ids in the path, not names.** A path of slugs is readable in psql and
wrong the first time somebody renames Kerala; the row would then disagree
with every descendant until a job rewrote them. Ids never change.
"""

from __future__ import annotations

import uuid
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey


class FolderKind(StrEnum):
    """What a level of the tree means.

    One value per level of the tree PT-006 builds: State → School → Class →
    Section, which is how the sheets physically arrive -- a coordinator
    hands over one school's bundle, sorted by class and section. The column
    is a label rather than a structure: nothing here enforces that a class
    sits under a school, so a hand-made State → Class tree from before the
    importer still reads correctly.
    """

    STATE = "state"
    SCHOOL = "school"
    CLASS = "class"
    SECTION = "section"


MAX_FOLDER_NAME = 120

#: Room for a path of ids at a depth no contest will reach. A uuid and its
#: separator are 37 characters, so this holds thirteen levels.
MAX_PATH = 512


class Folder(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "folders"
    __table_args__ = (
        CheckConstraint("kind IN ('state', 'school', 'class', 'section')", name="kind_is_known"),
        CheckConstraint("name = btrim(name) AND name <> ''", name="name_is_trimmed"),
        CheckConstraint("depth >= 0", name="depth_is_not_negative"),
        # The invariant every query here depends on: a path begins and ends
        # with a separator, so `LIKE path || '%'` cannot match a sibling
        # whose id merely starts with the same characters.
        CheckConstraint("path LIKE '/%' AND path LIKE '%/'", name="path_is_separator_wrapped"),
        # Two sibling folders of one name are a mistake -- a report grouped
        # by folder would show "Class 3" twice with the students split
        # between them, and nothing on the screen would say why.
        #
        # coalesce because parent_id is null at the root and Postgres treats
        # NULLs as distinct: without it, two states of the same name are
        # both accepted.
        Index(
            "uq_folders_sibling_name",
            "evaluation_id",
            text("coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid)"),
            text("lower(name)"),
            unique=True,
        ),
        # The subtree query. `WHERE evaluation_id = ? AND path LIKE '/a/b/%'`
        # reads a range of this index rather than the whole tree.
        Index("ix_folders_evaluation_path", "evaluation_id", "path"),
    )

    evaluation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("evaluations.id", ondelete="CASCADE"),
        nullable=False,
    )
    #: Null at the root. CASCADE, so deleting a state takes its classes --
    #: the service refuses to delete a folder that still has children, and
    #: this is what keeps the table consistent if one is removed by hand.
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("folders.id", ondelete="CASCADE"), default=None
    )
    name: Mapped[str] = mapped_column(String(MAX_FOLDER_NAME), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)

    #: `/<root id>/…/<own id>/`. Includes itself, so the subtree of a folder
    #: is `path LIKE self.path || '%'` and includes the folder -- which is
    #: what "score this folder" means to the person who clicked it.
    path: Mapped[str] = mapped_column(String(MAX_PATH), nullable=False)
    #: Derived from the path and stored, because ordering a tree for display
    #: needs it on every row and counting separators in SQL to get it would
    #: be a function call per row on every read.
    depth: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0)
    #: Where a folder sits among its siblings before its name is consulted.
    #: Classes need it: by name, "IX" sorts before "V" and "UKG" after
    #: "LKG" only by luck. The importer sets it from the grade (LKG -2,
    #: UKG -1, I 1 … XII 12); everything else is 0 and falls back to name.
    sort_key: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, default=0, server_default=text("0")
    )

    def child_path(self, child_id: uuid.UUID) -> str:
        return f"{self.path}{child_id}/"
