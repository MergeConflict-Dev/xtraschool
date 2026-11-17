"""a word is a state word or a national one, never both

Revision ID: 0013_retire_both_scope
Revises: 0012_split_word_scopes
Created: 2026-11-18 09:00:00.000000

The previous migration converted every row. This one stops new ones being
written, which is a separate step on purpose: a constraint added before the
data was clean would have failed on 12,618 rows, and a constraint never
added at all leaves the old value reachable through the API for as long as
anybody remembers not to use it.

The constraint covers **every row, not just the live ones**. That is why
migration 0012 converted soft-deleted words too -- a single withdrawn row
still marked 'both' would fail this, days later, with nothing obviously
connecting the two.

`exam_sessions.scope` is deliberately left alone.
------------------------------------------------

That column records what an examiner *ran*, and examiners are installed
software. A laptop on beta.8 can still be holding a session recorded as
'both', queued to upload the next time it has signal. Tightening that
constraint now turns the upload into a 422 that the examiner can never
clear: the session is already over, the rows are already written, and
nothing on that laptop can change what it says.

It comes out once the fleet has moved on and the sessions table holds no
'both' rows. Deleting this paragraph is part of that change.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0013_retire_both_scope"
down_revision: str | None = "0012_split_word_scopes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD = "scope IN ('national', 'state', 'both')"
_NEW = "scope IN ('national', 'state')"


def upgrade() -> None:
    op.drop_constraint("scope_is_known", "words", type_="check")
    op.create_check_constraint("scope_is_known", "words", _NEW)


def downgrade() -> None:
    op.drop_constraint("scope_is_known", "words", type_="check")
    op.create_check_constraint("scope_is_known", "words", _OLD)
