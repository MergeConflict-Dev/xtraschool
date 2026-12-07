"""Reading and writing the platform's settings rows.

Named `settings_store` rather than `settings` because `extraschool_api.settings`
already exists and is the deployment's configuration -- the environment, the
secrets, the hosts. These two are easy to confuse and must not be: that one
needs a deploy to change, this one is changed in the portal between
contests.

**Every read validates.** A row can outlive the code that wrote it, a
database can be edited by hand, and a value read back is not a promise. An
unreadable value is treated as "no decision made" rather than as an error,
because the alternative is a settings row stopping every examiner in the
country from starting a session.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.models.setting import SPELLBEE_SCOPES_KEY, AppSetting
from extraschool_api.models.word import Scope

#: What an examiner may run when nobody has decided otherwise.
#:
#: Both, deliberately. The absent row has to mean "unrestricted": a fresh
#: environment, a failed read and a database restored without this table all
#: land here, and the safe answer in each is the behaviour the app had
#: before this setting existed. Defaulting to one scope would turn a missing
#: row into a contest nobody can run.
DEFAULT_SCOPES: tuple[Scope, ...] = (Scope.STATE, Scope.NATIONAL)


def _clean(raw: Any) -> tuple[Scope, ...] | None:
    """The stored value as scopes, or None if it is not usable.

    Order is fixed here rather than taken from the row, so the portal and
    the examiner list the two the same way round however they were saved.
    """
    if not isinstance(raw, list):
        return None
    allowed = {value for value in raw if isinstance(value, str) and value in set(Scope)}
    if not allowed:
        return None
    return tuple(scope for scope in DEFAULT_SCOPES if scope in allowed)


async def spellbee_scopes(db: AsyncSession) -> tuple[Scope, ...]:
    """Which scopes an examiner may run. Never empty."""
    row = await db.get(AppSetting, SPELLBEE_SCOPES_KEY)
    if row is None:
        return DEFAULT_SCOPES
    return _clean(row.value) or DEFAULT_SCOPES


async def set_spellbee_scopes(
    db: AsyncSession, scopes: list[Scope], *, actor_id: uuid.UUID | None
) -> tuple[Scope, ...]:
    """Store the choice. Added to the session; the caller commits.

    Upserted rather than read-then-write: two admins saving at once would
    otherwise race between the SELECT and the INSERT, and one of them would
    get a primary-key violation instead of saving.
    """
    chosen = _clean([str(scope) for scope in scopes])
    # The router rejects an empty list before this with a 422 the screen can
    # show. This is the second guard, for every caller that is not it.
    assert chosen, "at least one scope is required"

    statement = (
        insert(AppSetting)
        .values(key=SPELLBEE_SCOPES_KEY, value=list(chosen), updated_by=actor_id)
        .on_conflict_do_update(
            index_elements=[AppSetting.key],
            set_={"value": list(chosen), "updated_by": actor_id},
        )
    )
    await db.execute(statement)
    return chosen


async def spellbee_scopes_updated(db: AsyncSession) -> tuple[Any, uuid.UUID | None]:
    """When it was last changed and by whom, or (None, None) if never."""
    row = (
        await db.execute(
            select(AppSetting.updated_at, AppSetting.updated_by).where(
                AppSetting.key == SPELLBEE_SCOPES_KEY
            )
        )
    ).first()
    return (row[0], row[1]) if row else (None, None)
