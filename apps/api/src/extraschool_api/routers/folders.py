"""The folder tree (PT-008).

Nested under `/evaluations/{evaluation_id}` so that the scoping in
`security/authorize.py` works: the path parameter is what tells it whether
a grant made on one contest applies here. A top-level `/folders/{id}` would
name no evaluation and a scoped grant would authorise nothing -- or, read
the other way, a folder id from one contest would be reachable through
another's permissions.

Each node on the tree carries `students`: how many of the master's
students are at or below it. Entry counts join it when entries exist
(PT-012).
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel, ConfigDict, Field

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.db import SessionDep
from extraschool_api.models.folder import MAX_FOLDER_NAME, Folder, FolderKind
from extraschool_api.security.permissions import Permission
from extraschool_api.services import folders as service
from extraschool_api.services import students as student_service

router = APIRouter(prefix="/evaluations/{evaluation_id}/folders", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.EVALUATIONS_READ))]
WriteDep = Annotated[Principal, Depends(require(Permission.EVALUATIONS_WRITE))]


class FolderOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    parent_id: uuid.UUID | None = None
    name: str
    kind: FolderKind
    depth: int

    @classmethod
    def of(cls, folder: Folder) -> FolderOut:
        return cls(
            id=folder.id,
            parent_id=folder.parent_id,
            name=folder.name,
            kind=FolderKind(folder.kind),
            depth=folder.depth,
        )


class FolderNode(FolderOut):
    """The same folder, carrying its children.

    Nested rather than flat-with-parent-ids because the sidebar renders a
    tree, and a client that had to assemble one would reimplement
    `to_tree` in TypeScript.
    """

    #: Students at or below this folder, from the master (PT-006).
    students: int = 0
    children: list[FolderNode] = Field(default_factory=list)

    @classmethod
    def of_node(cls, node: service.TreeNode, counts: dict[uuid.UUID, int]) -> FolderNode:
        children = [cls.of_node(child, counts) for child in node.children]
        return cls(
            **FolderOut.of(node.folder).model_dump(),
            students=counts.get(node.folder.id, 0) + sum(child.students for child in children),
            children=children,
        )


class FolderIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=MAX_FOLDER_NAME)
    kind: FolderKind
    parent_id: uuid.UUID | None = None


class FolderPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=MAX_FOLDER_NAME)


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


@router.get("", summary="The folder tree", response_model=Envelope[list[FolderNode]])
async def get_tree(
    request: Request, session: SessionDep, _principal: ReadDep, evaluation_id: uuid.UUID
) -> Envelope[list[FolderNode]]:
    folders = await service.list_folders(session, evaluation_id)
    counts = await student_service.counts_by_folder(session, evaluation_id)
    return envelope(
        [FolderNode.of_node(node, counts) for node in service.to_tree(folders)], _rid(request)
    )


@router.get(
    "/{folder_id}/subtree",
    summary="A folder and everything under it",
    response_model=Envelope[list[FolderOut]],
)
async def get_subtree(
    request: Request,
    session: SessionDep,
    _principal: ReadDep,
    evaluation_id: uuid.UUID,
    folder_id: uuid.UUID,
) -> Envelope[list[FolderOut]]:
    """What "evaluate this state" means, listed.

    Inclusive of the folder itself, which is the half people assume and the
    half that would be wrong to leave out.
    """
    rows = await service.subtree(session, evaluation_id, folder_id)
    return envelope([FolderOut.of(folder) for folder in rows], _rid(request))


@router.post(
    "",
    summary="Create a folder",
    status_code=status.HTTP_201_CREATED,
    response_model=Envelope[FolderOut],
)
async def create_folder(
    request: Request,
    session: SessionDep,
    _principal: WriteDep,
    evaluation_id: uuid.UUID,
    body: FolderIn,
) -> Envelope[FolderOut]:
    """Mostly PT-006's job, through the service rather than here.

    Kept as an endpoint because a contest sometimes grows a class the master
    did not have, and because a tree that can only be built by an import is
    a tree nobody can correct.
    """
    folder = await service.create_folder(
        session, evaluation_id, name=body.name, kind=body.kind, parent_id=body.parent_id
    )
    return envelope(FolderOut.of(folder), _rid(request))


@router.patch("/{folder_id}", summary="Rename a folder", response_model=Envelope[FolderOut])
async def rename_folder(
    request: Request,
    session: SessionDep,
    _principal: WriteDep,
    evaluation_id: uuid.UUID,
    folder_id: uuid.UUID,
    body: FolderPatch,
) -> Envelope[FolderOut]:
    folder = await service.rename_folder(session, evaluation_id, folder_id, name=body.name)
    return envelope(FolderOut.of(folder), _rid(request))


@router.delete(
    "/{folder_id}",
    summary="Delete an empty folder",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_folder(
    session: SessionDep,
    _principal: WriteDep,
    evaluation_id: uuid.UUID,
    folder_id: uuid.UUID,
) -> None:
    await service.delete_folder(session, evaluation_id, folder_id)
