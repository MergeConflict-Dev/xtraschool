"""Resolving what a request may do (SH-014).

The pure half: who holds which roles here, and what that adds up to. The
`require(permission)` dependency that routers actually depend on lives in
`api/deps.py`, beside the session and current-user dependencies it needs --
putting it here would mean this module importing `api.deps` while `api.deps`
imports this one.

DEVELOPMENT.md section 2: "Every router depends on `require_role(scope)`
which resolves the user, role grants and folder scope in one query."

The scope is the thing to understand here. A grant is either global
(`evaluation_id IS NULL`) or tied to one evaluation. So "may this person do
this" is not a question about the person alone — it is a question about the
person *and the evaluation they are acting on*. A check that forgets the
second half is the bug this module exists to prevent: it reads as working,
passes every test written against a single evaluation, and quietly lets an
Evaluator on one contest mark entries in another.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

import structlog
from fastapi import Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Permission, Role

log = structlog.get_logger()


@dataclass(frozen=True)
class Principal:
    """The signed-in user, with what they may do already worked out.

    Routers take this instead of `User` so that the answer is computed once
    per request rather than once per check, and so a handler cannot forget
    to ask.
    """

    user: User
    #: Roles in force for this request, after the evaluation scope was applied.
    roles: frozenset[Role]
    permissions: frozenset[Permission]
    #: The evaluation this request is about, if its route named one.
    evaluation_id: uuid.UUID | None

    def can(self, permission: Permission) -> bool:
        return permission in self.permissions

    @property
    def is_examiner_only(self) -> bool:
        """True for a desktop-app account and nothing else.

        Worth naming: an examiner account lives on a laptop carried into a
        school hall, and several endpoints treat it differently from a
        member of staff who happens to also hold the role.
        """
        return self.roles == frozenset({Role.EXAMINER})


async def load_roles(
    db: AsyncSession, user_id: uuid.UUID, evaluation_id: uuid.UUID | None
) -> frozenset[Role]:
    """Every role this user holds that applies here. One query.

    Global grants always apply; scoped ones only when the request named the
    evaluation they are for. Asking the database to filter rather than
    loading them all and filtering in Python keeps it one round trip, which
    matters because this runs on every authorised request.
    """
    stmt = select(RoleGrant.role).where(RoleGrant.user_id == user_id)
    if evaluation_id is None:
        # No evaluation in the route, so only grants that are not tied to one
        # can speak. A scoped grant is not "weaker global" -- it says
        # nothing at all about an endpoint outside its evaluation.
        stmt = stmt.where(RoleGrant.evaluation_id.is_(None))
    else:
        stmt = stmt.where(
            (RoleGrant.evaluation_id.is_(None)) | (RoleGrant.evaluation_id == evaluation_id)
        )

    rows = (await db.execute(stmt)).scalars().all()
    return frozenset(Role(row) for row in rows)


def evaluation_from_request(request: Request) -> uuid.UUID | None:
    """The evaluation a route is about, from its path.

    Read from path parameters rather than taken as an argument, so that a
    route cannot be scoped incorrectly by forgetting to pass it. Routes name
    it `evaluation_id`, which is a convention this function depends on and
    `test_permissions.py` asserts.
    """
    raw = request.path_params.get("evaluation_id")
    if raw is None:
        return None
    try:
        return uuid.UUID(str(raw))
    except ValueError:
        # Not a uuid, so it cannot name an evaluation. 404 rather than 422:
        # the route does not exist for this value, and saying which part was
        # malformed only helps someone probing the shape of the ids.
        raise ProblemError(
            status.HTTP_404_NOT_FOUND, ErrorCode.NOT_FOUND, "That evaluation"
        ) from None


__all__ = ["Principal", "evaluation_from_request", "load_roles"]
