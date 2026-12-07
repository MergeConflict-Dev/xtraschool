"""Platform settings, one row per setting.

A key and a JSON value rather than a column per setting. There is one
setting today -- which Spell Bee scopes an examiner may run -- and a table
shaped around it would mean a migration for the second one. A key/value row
is a migration once.

**Not configuration of the deployment.** Secrets, hosts and feature flags
live in `settings.py` and come from the environment; this table is for
decisions a person makes in the portal and changes between contests. The
test for which is which: if changing it should need a deploy, it does not
belong here.

Who last changed it is kept so the audit line is not the only record -- the
settings screen itself can say it, which is the question actually asked
("who turned National off?") at the moment somebody notices.

No `created_at`, so not `Timestamped`: a row here is upserted and the key is
the identity, so "when this setting was first written" is an artefact of
which environment ran which deploy and answers nothing anybody asks.
`AuditLine` and `LoginAttempt` drop the other half of the mixin for the
same kind of reason.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base

#: The one setting that exists. Named here rather than spelled in the
#: router, because the examiner sync reads the same row.
SPELLBEE_SCOPES_KEY = "spellbee.scopes"


class AppSetting(Base):
    __tablename__ = "app_settings"

    #: Dotted and stable: "spellbee.scopes". Never renamed -- the row is the
    #: setting, so a rename is a reset to the default on every environment.
    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    #: Whatever the setting is. A list, an object, a number: the shape is
    #: the reader's to know, and each reader validates it (see
    #: services/settings_store.py), because a row can outlive the code that
    #: wrote it and a stored value is not a promise.
    value: Mapped[Any] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )
    #: Null for a value that was never set by a person: the default, or a
    #: migration. SET NULL rather than CASCADE -- deleting an account must
    #: not delete the setting it last changed.
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), default=None
    )
