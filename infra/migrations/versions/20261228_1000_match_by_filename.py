"""upload batches: matched by file name, not by a QR label

Revision ID: 0029_match_by_filename
Revises: 0028_run_kinds
Created: 2026-12-28 10:00:00.000000

The client stopped printing QR labels. A school now uploads one file per
student, named with the student's register number, and the file name is
what matches it to the master. `match_by` records which rule an upload was
read by, so that a contest uploaded under the old rule keeps reading -- and
explaining -- its pages the old way:

* `qr` -- a scanned bundle whose pages were matched by their labels. Every
  upload made before this migration.
* `filename` -- one student's file, matched by its name.
* `row` -- sheets uploaded from a student's row, whose owner a person chose.

Adds a column with a default, so no existing row is rewritten by hand.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0029_match_by_filename"
down_revision: str | None = "0028_run_kinds"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "upload_batches",
        sa.Column("match_by", sa.String(10), nullable=False, server_default="qr"),
    )
    op.create_check_constraint(
        "match_by_is_known", "upload_batches", "match_by IN ('qr', 'filename', 'row')"
    )


def downgrade() -> None:
    op.drop_constraint("match_by_is_known", "upload_batches", type_="check")
    op.drop_column("upload_batches", "match_by")
