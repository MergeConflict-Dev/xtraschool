"""Contests (PT-003).

The path parameter is `evaluation_id` and must stay that way.
`security/authorize.py` reads it out of the path to decide whether a grant
scoped to one contest applies to this request, and `test_permissions.py`
asserts the convention. Renaming it to `id` would not fail a type check --
it would quietly make every scoped grant apply to nothing.

`GET ""` is the exception, because it names no evaluation and so cannot be
scoped that way. It asks the repository which contests this person may see
instead; `repositories/evaluations.visible_to` explains why.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, status
from pydantic import BaseModel, ConfigDict, Field, model_validator

from extraschool_api.api.deps import CurrentUserDep, Principal, TaskQueueDep, require
from extraschool_api.api.envelope import Acknowledged, Envelope, Page, envelope
from extraschool_api.api.errors import forbidden
from extraschool_api.api.pagination import (
    DEFAULT_PAGE_SIZE,
    MAX_LIMIT,
    OffsetParams,
    PageParamsDep,
)
from extraschool_api.db import SessionDep
from extraschool_api.models.evaluation import (
    MAX_NAME,
    MAX_THEME,
    MAX_YEAR,
    MIN_YEAR,
    Evaluation,
    EvaluationStatus,
    Module,
)
from extraschool_api.repositories import evaluations as repo
from extraschool_api.security.authorize import load_roles
from extraschool_api.security.permissions import Permission, allows
from extraschool_api.services import evaluations as service

router = APIRouter(prefix="/evaluations", tags=["evaluation"])

ReadDep = Annotated[Principal, Depends(require(Permission.EVALUATIONS_READ))]
WriteDep = Annotated[Principal, Depends(require(Permission.EVALUATIONS_WRITE))]
LifecycleDep = Annotated[Principal, Depends(require(Permission.EVALUATIONS_LIFECYCLE))]


async def _deleter(
    principal: Annotated[Principal, Depends(require(Permission.EVALUATIONS_DELETE))],
    session: SessionDep,
) -> Principal:
    """An Admin on a global grant, and nobody else.

    `require` alone would also accept an Admin grant scoped to this very
    contest, because the route names it. Deleting is the platform's act, as
    managing accounts is -- and those routes name no contest, so only global
    grants can reach them. This asks the same question here.
    """
    everywhere = await load_roles(session, principal.user.id, None)
    if not allows(everywhere, Permission.EVALUATIONS_DELETE):
        # The same words `require` uses: which grant was missing is not the
        # caller's business.
        raise forbidden("Your account does not have access to this.")
    return principal


DeleteDep = Annotated[Principal, Depends(_deleter)]


class EvaluationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    year: int
    module: Module
    theme: str | None = None
    description: str | None = None
    status: EvaluationStatus
    finalised_at: str | None = None
    archived_at: str | None = None
    created_at: str
    #: Whether *this* reader has pinned it. A property of the pair, not of
    #: the contest, which is why it is filled in by the handler rather than
    #: read off the row.
    pinned: bool = False

    @classmethod
    def of(cls, evaluation: Evaluation, *, pinned: bool = False) -> EvaluationOut:
        return cls(
            id=evaluation.id,
            name=evaluation.name,
            year=evaluation.year,
            module=Module(evaluation.module),
            theme=evaluation.theme,
            description=evaluation.description,
            status=EvaluationStatus(evaluation.status),
            finalised_at=evaluation.finalised_at.isoformat() if evaluation.finalised_at else None,
            archived_at=evaluation.archived_at.isoformat() if evaluation.archived_at else None,
            created_at=evaluation.created_at.isoformat(),
            pinned=pinned,
        )


class EvaluationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=MAX_NAME)
    year: int = Field(ge=MIN_YEAR, le=MAX_YEAR)
    module: Module
    theme: str | None = Field(default=None, max_length=MAX_THEME)
    description: str | None = None

    @model_validator(mode="after")
    def _theme_is_for_drawing(self) -> EvaluationIn:
        """A 422 against the field, rather than a 500 from the CHECK.

        The constraint in the model is the real guard -- an import or a fix
        in psql goes around this -- but a form needs to be told which box
        is wrong, and a database error cannot say.
        """
        if self.theme is not None and self.module is not Module.DRAWING:
            raise ValueError("Only a drawing contest has a theme.")
        return self


class EvaluationPatch(BaseModel):
    """Only what is present is changed.

    `module` is absent on purpose and cannot be added: the two contests are
    scored by different code against different rubrics, so switching one
    after entries exist leaves marks nothing can explain.
    """

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=MAX_NAME)
    year: int | None = Field(default=None, ge=MIN_YEAR, le=MAX_YEAR)
    #: Explicit null clears the theme; absent leaves it alone. The two are
    #: different requests and `model_fields_set` is what tells them apart.
    theme: str | None = Field(default=None, max_length=MAX_THEME)
    description: str | None = None


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


# `/shortlist` is declared before `/{evaluation_id}`, or the path parameter
# swallows it and the route answers 404 for a word that is not a uuid. The
# same trap PT-043's /export fell into.
@router.get(
    "/shortlist",
    summary="Pinned and recently opened",
    response_model=Envelope[list[EvaluationOut]],
)
async def shortlist(
    request: Request, session: SessionDep, user: CurrentUserDep
) -> Envelope[list[EvaluationOut]]:
    """What this person was last working on.

    No permission dependency, because there is no evaluation in the path to
    scope one against -- `visible_to` does the work instead, and a reader
    with no grant anywhere gets an empty list rather than a 403.
    """
    visible = await repo.visible_to(session, user.id)
    rows = await service.shortlist(session, user.id, visible=visible)
    return envelope(
        [EvaluationOut.of(evaluation, pinned=pinned) for evaluation, pinned in rows],
        _rid(request),
    )


@router.get("", summary="List contests", response_model=Page[EvaluationOut])
async def list_evaluations(
    request: Request,
    session: SessionDep,
    user: CurrentUserDep,
    params: PageParamsDep,
    q: Annotated[
        str | None, Query(max_length=100, description="Part of a name or a theme.")
    ] = None,
    year: Annotated[int | None, Query(ge=MIN_YEAR, le=MAX_YEAR)] = None,
    module: Annotated[Module | None, Query()] = None,
    status_: Annotated[
        EvaluationStatus | None,
        Query(alias="status", description="Archived contests are included by default."),
    ] = None,
    page: Annotated[
        int | None,
        Query(
            ge=1,
            description=(
                "Numbered pages instead of a cursor, for the portal's table. "
                "Section 3.2 allows this for admin tables; past the row "
                "ceiling in api/pagination.py it is a 422. Ignores ?cursor=."
            ),
        ),
    ] = None,
    page_size: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_PAGE_SIZE,
) -> Page[EvaluationOut]:
    """Every contest this person may see.

    Scoped by grant rather than by a permission dependency. The route names
    no evaluation, so `load_roles` would see global grants only, and an
    Evaluator whose one grant is on a single contest would be refused the
    list and left with no way to reach it.

    There is no `state` filter yet. A contest's states are the states of its
    students, and students arrive with PT-006 -- a filter over a table that
    does not exist would be a parameter that silently matches everything.
    """
    visible = await repo.visible_to(session, user.id)
    filters = {"q": q, "year": year, "module": module, "status": status_}

    if page is not None:
        numbered = await service.list_evaluations_by_page(
            session,
            params=OffsetParams(page=page, page_size=page_size, sort=params.sort),
            visible=visible,
            **filters,
        )
        rows, meta = numbered.rows, numbered.meta
    else:
        result = await service.list_evaluations(session, params=params, visible=visible, **filters)
        rows, meta = result.rows, result.meta

    pinned = await repo.bookmarks_for(session, user.id, [row.id for row in rows])
    return Page[EvaluationOut](
        data=[
            EvaluationOut.of(
                row,
                pinned=(row.id in pinned and pinned[row.id].pinned_at is not None),
            )
            for row in rows
        ],
        meta=meta.model_copy(update={"request_id": _rid(request)}),
    )


@router.post(
    "",
    summary="Create a contest",
    status_code=status.HTTP_201_CREATED,
    response_model=Envelope[EvaluationOut],
)
async def create_evaluation(
    request: Request, session: SessionDep, principal: WriteDep, body: EvaluationIn
) -> Envelope[EvaluationOut]:
    evaluation = await service.create_evaluation(
        session,
        name=body.name,
        year=body.year,
        module=body.module,
        theme=body.theme,
        description=body.description,
        created_by=principal.user.id,
    )
    return envelope(EvaluationOut.of(evaluation), _rid(request))


@router.get("/{evaluation_id}", summary="One contest", response_model=Envelope[EvaluationOut])
async def get_evaluation(
    request: Request,
    session: SessionDep,
    principal: ReadDep,
    evaluation_id: uuid.UUID,
) -> Envelope[EvaluationOut]:
    """Opening a contest is what makes it 'recent' for this person."""
    evaluation = await service.get_evaluation(session, evaluation_id, opened_by=principal.user.id)
    marks = await repo.bookmarks_for(session, principal.user.id, [evaluation.id])
    bookmark = marks.get(evaluation.id)
    return envelope(
        EvaluationOut.of(
            evaluation, pinned=bookmark is not None and bookmark.pinned_at is not None
        ),
        _rid(request),
    )


@router.patch("/{evaluation_id}", summary="Edit a contest", response_model=Envelope[EvaluationOut])
async def update_evaluation(
    request: Request,
    session: SessionDep,
    _principal: WriteDep,
    evaluation_id: uuid.UUID,
    body: EvaluationPatch,
) -> Envelope[EvaluationOut]:
    evaluation = await service.update_evaluation(
        session,
        evaluation_id,
        name=body.name,
        year=body.year,
        theme=body.theme,
        description=body.description,
        # An explicit `"theme": null` clears it; leaving the key out does
        # not. Without this the two are indistinguishable and a rename would
        # wipe the brief.
        clear_theme="theme" in body.model_fields_set and body.theme is None,
    )
    return envelope(EvaluationOut.of(evaluation), _rid(request))


@router.delete(
    "/{evaluation_id}", summary="Delete a contest", response_model=Envelope[Acknowledged]
)
async def delete_evaluation(
    request: Request,
    session: SessionDep,
    queue: TaskQueueDep,
    _principal: DeleteDep,
    evaluation_id: uuid.UUID,
) -> Envelope[Acknowledged]:
    """The contest and everything in it: students, folders, papers, sheets,
    marks, runs, labels printed, pins and grants. Its files in the bucket
    follow in the background.

    Admin only, on a global grant. Not undoable -- `archive` is. Refused with
    409 while a marking run is going.
    """
    await service.delete_evaluation(session, queue, evaluation_id)
    return envelope(Acknowledged(), _rid(request))


@router.post(
    "/{evaluation_id}/finalise",
    summary="Finalise a contest",
    response_model=Envelope[EvaluationOut],
)
async def finalise(
    request: Request, session: SessionDep, _principal: LifecycleDep, evaluation_id: uuid.UUID
) -> Envelope[EvaluationOut]:
    """The marks are final and the results may be published."""
    return envelope(EvaluationOut.of(await service.finalise(session, evaluation_id)), _rid(request))


@router.post(
    "/{evaluation_id}/archive",
    summary="Archive a contest",
    response_model=Envelope[EvaluationOut],
)
async def archive(
    request: Request, session: SessionDep, _principal: LifecycleDep, evaluation_id: uuid.UUID
) -> Envelope[EvaluationOut]:
    """Put it away. `reopen` brings it back -- see the service."""
    return envelope(EvaluationOut.of(await service.archive(session, evaluation_id)), _rid(request))


@router.post(
    "/{evaluation_id}/reopen",
    summary="Reopen a contest",
    response_model=Envelope[EvaluationOut],
)
async def reopen(
    request: Request, session: SessionDep, _principal: LifecycleDep, evaluation_id: uuid.UUID
) -> Envelope[EvaluationOut]:
    """Back to open, from finalised or from archived."""
    return envelope(EvaluationOut.of(await service.reopen(session, evaluation_id)), _rid(request))


@router.put("/{evaluation_id}/pin", summary="Pin a contest", response_model=Envelope[Acknowledged])
async def pin(
    request: Request, session: SessionDep, principal: ReadDep, evaluation_id: uuid.UUID
) -> Envelope[Acknowledged]:
    """A shortcut for this reader only. Pinning changes nothing for anybody else."""
    await service.set_pinned(session, evaluation_id, principal.user.id, pinned=True)
    return envelope(Acknowledged(), _rid(request))


@router.delete(
    "/{evaluation_id}/pin", summary="Unpin a contest", response_model=Envelope[Acknowledged]
)
async def unpin(
    request: Request, session: SessionDep, principal: ReadDep, evaluation_id: uuid.UUID
) -> Envelope[Acknowledged]:
    await service.set_pinned(session, evaluation_id, principal.user.id, pinned=False)
    return envelope(Acknowledged(), _rid(request))
