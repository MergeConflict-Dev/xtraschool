"""baseline: extensions

The first migration. It creates no tables — it makes the database capable of
holding the ones that follow.

Locally `infra/postgres/init/02-extensions.sql` already installs these, but
that script only runs on an empty data directory and never runs at all on
Cloud SQL. Doing it here means a fresh Cloud SQL instance and a developer's
container reach the same state by the same path.

Revision ID: 0001_baseline
Revises:
Created: 2026-11-04
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0001_baseline"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# pg_trgm  — trigram ILIKE for the `q` filter on students.name and words.word.
#            DEVELOPMENT.md 3.2 forbids unindexed %q% searches; this is what
#            makes the indexed version possible.
# btree_gin — composite GIN indexes mixing a trigram column with a scalar,
#            which is what "filter by class AND search by name" needs.
EXTENSIONS = ("pg_trgm", "btree_gin")


def upgrade() -> None:
    for ext in EXTENSIONS:
        op.execute(f'CREATE EXTENSION IF NOT EXISTS "{ext}"')
    # gen_random_uuid() is built into Postgres 13+, so uuid-ossp is not
    # needed. models/base.py uses the built-in.


def downgrade() -> None:
    # Deliberately not dropping them. An extension is shared by the whole
    # database, dropping one cascades to every index that depends on it, and
    # nothing is gained by removing a capability. Downgrading past this
    # revision leaves the extensions in place, which is harmless.
    pass
