"""What the portal has decided for everybody.

    GET  /settings/spellbee   which scopes an examiner may run (portal)
    PUT  /settings/spellbee   change them (Admin)
    GET  /examiner/settings   the same value, for the desktop app

**Two callers, two front doors, one value.** The portal signs in with a
session cookie and the desktop app with a bearer token (ADR / contract.ts:
the two sign-in modes are deliberately separate route trees, so that one
cannot be confused for the other). A cookie dependency cannot read a bearer
token, so an endpoint gated on `require(...)` answers 401 to every laptop
in the country -- which is how this was first written, and it reads at the
setup screen as "the portal could not be reached".

So the desktop app gets `/examiner/settings`, beside `/examiner/sync`,
authenticated the way everything else it calls is. Both read the same row
through `settings_store`, and they are in this one file so that nobody
changes what the portal allows without seeing what the laptop is told.

The read is deliberately cheap and uncached. An examiner's laptop asks for
it before every session and before every next student, on a connection that
is already carrying a video call.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from extraschool_api.api.deps import Principal, require
from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.db import SessionDep
from extraschool_api.models.word import Scope
from extraschool_api.routers.examiner_auth import BearerDep
from extraschool_api.security.permissions import Permission
from extraschool_api.services import audit
from extraschool_api.services import settings_store as store

router = APIRouter(prefix="/settings", tags=["settings"])

#: The desktop app's door onto the same value. Under /examiner with the
#: rest of what a laptop calls, and tagged spellbee so it lands in the same
#: client namespace as the sync endpoints beside it.
examiner_router = APIRouter(prefix="/examiner", tags=["spellbee"])


def _rid(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


class SpellBeeSettingsOut(BaseModel):
    """Never empty. See services/settings_store.py for why an absent row is both."""

    scopes: list[Scope]


class SpellBeeSettingsIn(BaseModel):
    #: `min_length=1` is the rule, stated where FastAPI will enforce it
    #: before the handler runs. The screen disables the last checkbox, but a
    #: rule that lives only in a browser is one request away from leaving
    #: every examiner unable to start a contest.
    scopes: list[Scope] = Field(min_length=1)


@router.get(
    "/spellbee",
    summary="Which Spell Bee scopes an examiner may run",
    response_model=Envelope[SpellBeeSettingsOut],
)
async def get_spellbee_settings(
    request: Request,
    session: SessionDep,
    _principal: Annotated[Principal, Depends(require(Permission.WORDS_READ))],
) -> Envelope[SpellBeeSettingsOut]:
    scopes = await store.spellbee_scopes(session)
    return envelope(SpellBeeSettingsOut(scopes=list(scopes)), _rid(request))


@router.put(
    "/spellbee",
    summary="Choose which Spell Bee scopes an examiner may run",
    response_model=Envelope[SpellBeeSettingsOut],
)
async def put_spellbee_settings(
    request: Request,
    session: SessionDep,
    body: SpellBeeSettingsIn,
    principal: Annotated[Principal, Depends(require(Permission.SETTINGS_WRITE))],
) -> Envelope[SpellBeeSettingsOut]:
    """Change them, and write a line saying who did.

    Duplicates in the list are harmless and collapse; an empty list cannot
    reach here (`min_length=1`), and is refused again below in case that
    constraint is ever loosened without this being reconsidered.
    """
    if not body.scopes:
        raise ProblemError(
            422,
            ErrorCode.UNPROCESSABLE,
            "At least one scope has to stay on, or no examiner can start a session.",
        )

    before = await store.spellbee_scopes(session)
    after = await store.set_spellbee_scopes(session, body.scopes, actor_id=principal.user.id)

    # Only when it actually changed. A line per press of Save, including the
    # ones that saved the same thing, is how an audit log becomes unreadable.
    if set(before) != set(after):
        audit.note(
            session,
            "spellbee.scopes_changed",
            evaluation_id=None,
            target="Spell Bee",
            before=[str(scope) for scope in before],
            after=[str(scope) for scope in after],
        )

    await session.commit()
    return envelope(SpellBeeSettingsOut(scopes=list(after)), _rid(request))


@examiner_router.get(
    "/settings",
    summary="What this installation lets an examiner run",
    response_model=Envelope[SpellBeeSettingsOut],
)
async def get_examiner_settings(
    request: Request,
    session: SessionDep,
    _bearer: BearerDep,
) -> Envelope[SpellBeeSettingsOut]:
    """The same row the portal's Configure panel writes.

    Bearer, not the session cookie: this is called from a laptop in a
    school hall, before the setup screen and before every next student.
    Holding a valid examiner token is the whole check -- there is no
    per-installation scoping to apply, and refusing a signed-in examiner
    the list of contests they may run would leave them a screen with no
    buttons and no explanation.
    """
    scopes = await store.spellbee_scopes(session)
    return envelope(SpellBeeSettingsOut(scopes=list(scopes)), _rid(request))
