"""The folder tree, and the two queries everything else asks of it (PT-008).

A contest is organised State → School → Class → Section. Nothing else in the module addresses
anything without a folder: entries belong to one, a scoring run takes a
subtree, results and reports are per folder, and the portal keeps the
chosen one in `?folder=`.

Two operations carry the weight, and they are opposites.

**Down**: `subtree` — everything at or below a folder. "Evaluate this
state" means its classes too, and the person who clicked it would be
surprised by anything else. A prefix match on the materialised path, one
index range, no recursion.

**Up**: `ancestors` — the folder and its parents, nearest first. This is the
"resolution by walking up" the acceptance asks for: a rubric, a passage or
a reference set is attached at some level and the nearest one wins, so that
a contest can set one default and a single class can override it. The walk
is here and is testable; *what* it resolves to arrives with PT-009, because
rubrics do not exist yet.

**No cache.** The acceptance says "Redis cache with invalidation" and that
line predates ADR 0007, which removed Memorystore, Redis and Valkey from
this platform entirely -- in production and locally. It is also the wrong
shape of problem: a contest's tree is a few dozen rows read from one index,
and a cache would add an invalidation bug to a query that does not have a
cost. SH-012's in-process `TotalCache` is the precedent if one is ever
measured to be needed.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError, not_found
from extraschool_api.models.folder import Folder, FolderKind
from extraschool_api.models.student import Student
from extraschool_api.services import audit
from extraschool_api.services import evaluations as evaluation_service
from extraschool_api.services.students import count_in_folder

log = structlog.get_logger()

#: Deep enough for State → District → Class → anything somebody invents, and
#: shallow enough that `MAX_PATH` cannot be reached. A tree deeper than this
#: is a modelling mistake rather than a contest.
MAX_DEPTH = 6


@dataclass(frozen=True)
class TreeNode:
    folder: Folder
    children: list[TreeNode]


def _conflict(name: str) -> ProblemError:
    return ProblemError(
        409,
        ErrorCode.CONFLICT,
        f"There is already a folder called {name} here. "
        "Two of one name split the same students between them.",
    )


async def _require(db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID) -> Folder:
    folder = (
        await db.execute(
            select(Folder).where(Folder.id == folder_id, Folder.evaluation_id == evaluation_id)
        )
    ).scalar_one_or_none()
    if folder is None:
        # Scoped to the evaluation in the path, not looked up by id alone. A
        # folder id from another contest must be a 404 here, or the route
        # becomes a way to read one contest's structure through another's
        # permissions.
        raise not_found("That folder")
    return folder


async def list_folders(db: AsyncSession, evaluation_id: uuid.UUID) -> list[Folder]:
    """Every folder in one contest, shallowest first and then by name.

    Ordering by `path` was the obvious choice and is wrong for display. A
    path is made of ids, so sibling order comes out as whatever uuids the
    database happened to generate -- the sidebar showed Class 4 above
    Class 3, which is how this was found.

    `depth` first is what `to_tree` needs: every parent is seen before any
    child, because all of depth 0 precedes all of depth 1. `name` is what a
    person reading the sidebar needs.

    `sort_key` sits between them, because names alone sort "Class IX"
    before "Class V". The importer sets it from the grade; every other
    folder has 0 and falls back to its name.
    """
    rows = (
        await db.execute(
            select(Folder)
            .where(Folder.evaluation_id == evaluation_id)
            .order_by(Folder.depth, Folder.sort_key, Folder.name)
        )
    ).scalars()
    return list(rows)


def to_tree(folders: list[Folder]) -> list[TreeNode]:
    """Nest a flat list that is ordered shallowest first.

    One pass, and it depends on every parent appearing before its children
    -- which ordering on `depth` guarantees. Any reordering that breaks
    that turns children into roots: the orphan branch below would keep them
    visible rather than dropping them, so the symptom is a silently
    flattened tree rather than an error.
    """
    nodes: dict[uuid.UUID, TreeNode] = {}
    roots: list[TreeNode] = []
    for folder in folders:
        node = TreeNode(folder=folder, children=[])
        nodes[folder.id] = node
        parent = nodes.get(folder.parent_id) if folder.parent_id else None
        if parent is None:
            # Either a root, or an orphan whose parent is missing. Showing
            # it at the top beats dropping it silently: a folder that holds
            # entries and renders nowhere is unreachable from the screen.
            roots.append(node)
        else:
            parent.children.append(node)
    return roots


async def subtree(db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID) -> list[Folder]:
    """A folder and everything under it.

    Inclusive, because "evaluate this state" means the state's own entries
    as well as its classes'.
    """
    folder = await _require(db, evaluation_id, folder_id)
    rows = (
        await db.execute(
            select(Folder)
            .where(
                Folder.evaluation_id == evaluation_id,
                # The trailing separator on `path` is what keeps this from
                # matching a sibling whose id happens to share a prefix.
                Folder.path.like(f"{folder.path}%"),
            )
            # Same order as the tree, for the same reason: a list of
            # folders about to be scored is read by a person.
            .order_by(Folder.depth, Folder.sort_key, Folder.name)
        )
    ).scalars()
    return list(rows)


def ancestor_ids(folder: Folder) -> list[uuid.UUID]:
    """The folder and its parents, nearest first.

    Read out of the path rather than fetched, so resolving an inherited
    setting costs no query of its own. Nearest first because that is the
    order a resolver wants: the first ancestor holding a value is the
    answer.
    """
    parts = [part for part in folder.path.split("/") if part]
    return [uuid.UUID(part) for part in reversed(parts)]


async def resolve_upwards(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    folder_id: uuid.UUID,
    *,
    holders: dict[uuid.UUID, object],
) -> object | None:
    """The nearest ancestor's value, or None.

    `holders` is whatever has been attached per folder -- rubrics, passages,
    reference drawings. None of those tables exist yet (PT-009), which is
    why this takes a mapping rather than querying one: the walk is the part
    PT-008 owns, and it is complete and tested without them.
    """
    folder = await _require(db, evaluation_id, folder_id)
    for ancestor in ancestor_ids(folder):
        if ancestor in holders:
            return holders[ancestor]
    return None


async def create_folder(
    db: AsyncSession,
    evaluation_id: uuid.UUID,
    *,
    name: str,
    kind: FolderKind,
    parent_id: uuid.UUID | None = None,
) -> Folder:
    # The contest has to exist, and be one this caller could act on. Reusing
    # the evaluation service means a folder cannot be hung off an id that
    # names nothing.
    await evaluation_service.get_evaluation(db, evaluation_id)

    name = " ".join(name.split())
    parent = await _require(db, evaluation_id, parent_id) if parent_id else None
    depth = parent.depth + 1 if parent else 0
    if depth >= MAX_DEPTH:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            f"Folders cannot nest more than {MAX_DEPTH} deep.",
        )

    if await _sibling_named(db, evaluation_id, parent_id, name):
        raise _conflict(name)

    folder = Folder(
        evaluation_id=evaluation_id,
        parent_id=parent_id,
        name=name,
        kind=kind.value,
        depth=depth,
        # A placeholder: the real path needs the id, which the database
        # generates. Filled in below, in the same transaction.
        path="/",
    )
    db.add(folder)
    await db.flush()
    folder.path = parent.child_path(folder.id) if parent else f"/{folder.id}/"
    audit.note(db, "folder.added", evaluation_id=evaluation_id, target=name, kind=folder.kind)
    await db.commit()
    await db.refresh(folder)
    log.info("folder_created", folder_id=str(folder.id), depth=depth)
    return folder


async def rename_folder(
    db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID, *, name: str
) -> Folder:
    """A rename and nothing else.

    Moving a folder is deliberately not here. It would have to rewrite the
    path of every descendant, and the only reason to move one is a master
    imported under the wrong state -- which PT-006's re-upload handles by
    building the tree again.
    """
    folder = await _require(db, evaluation_id, folder_id)
    name = " ".join(name.split())
    if name.lower() != folder.name.lower() and await _sibling_named(
        db, evaluation_id, folder.parent_id, name
    ):
        raise _conflict(name)

    if folder.name != name:
        audit.note(
            db,
            "folder.renamed",
            evaluation_id=evaluation_id,
            target=name,
            was=folder.name,
            kind=folder.kind,
        )
    folder.name = name
    # Students carry their state and school as text, for labels and QR
    # codes, so renaming those folders renames them too -- or a label would
    # print the old name under the new heading.
    column = {FolderKind.STATE.value: Student.state, FolderKind.SCHOOL.value: Student.school}.get(
        folder.kind
    )
    if column is not None:
        await db.execute(
            update(Student)
            .where(
                Student.evaluation_id == evaluation_id,
                Student.folder_id.in_(
                    select(Folder.id).where(
                        Folder.evaluation_id == evaluation_id,
                        Folder.path.like(f"{folder.path}%"),
                    )
                ),
            )
            .values({column.key: name})
        )
    await db.commit()
    await db.refresh(folder)
    return folder


async def delete_folder(db: AsyncSession, evaluation_id: uuid.UUID, folder_id: uuid.UUID) -> None:
    """Only a leaf.

    The foreign key cascades, so deleting a state would take its classes
    without a word. Refusing is the right answer: somebody clearing out one
    empty class should not be able to remove a whole state's structure with
    the same click.
    """
    folder = await _require(db, evaluation_id, folder_id)
    children = (
        await db.execute(
            select(func.count()).select_from(Folder).where(Folder.parent_id == folder.id)
        )
    ).scalar_one()
    if children:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            f"{folder.name} still holds {children} folder(s). Empty it first.",
        )
    students = await count_in_folder(db, folder.id)
    if students:
        raise ProblemError(
            409,
            ErrorCode.CONFLICT,
            f"{folder.name} still holds {students} student(s) from the master.",
        )

    audit.note(
        db, "folder.removed", evaluation_id=evaluation_id, target=folder.name, kind=folder.kind
    )
    await db.delete(folder)
    await db.commit()
    log.info("folder_deleted", folder_id=str(folder_id))


async def _sibling_named(
    db: AsyncSession, evaluation_id: uuid.UUID, parent_id: uuid.UUID | None, name: str
) -> bool:
    stmt = select(Folder.id).where(
        Folder.evaluation_id == evaluation_id,
        Folder.name.ilike(name),
    )
    stmt = stmt.where(
        Folder.parent_id.is_(None) if parent_id is None else Folder.parent_id == parent_id
    )
    return (await db.execute(stmt)).first() is not None


__all__ = [
    "MAX_DEPTH",
    "TreeNode",
    "ancestor_ids",
    "create_folder",
    "delete_folder",
    "list_folders",
    "rename_folder",
    "resolve_upwards",
    "subtree",
    "to_tree",
]
