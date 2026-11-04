# Migrations

```bash
uv run alembic revision --autogenerate -m "add words"   # draft from the models
uv run alembic upgrade head                             # apply
uv run alembic downgrade -1                             # undo the last one
uv run alembic current                                  # where is this database?
```

The URL comes from `DATABASE_URL` through `extraschool_api.settings`, so the
same commands work against the local stack and against Cloud SQL.

## Read what autogenerate wrote

It drafts; it does not decide. It routinely gets three things wrong, and each
one is quiet rather than loud:

- **It cannot see a model nothing imports.** Every model must be re-exported
  from `extraschool_api.models`, or autogenerate compares against a metadata
  that does not contain it and happily proposes nothing.
- **It writes `DROP` for anything it does not recognise**, including objects
  an extension owns.
- **It ignores data.** Adding a `NOT NULL` column to a populated table needs
  three steps — add nullable, backfill, then set the constraint — and
  autogenerate writes one.

## Both directions

Every migration needs a working `downgrade()`. The point is not elegance; it
is that a bad deploy at 9pm the night before a competition is recoverable.
A migration whose downgrade is `pass` is a one-way door.

## Rules that are not negotiable

- `audit_log` is append-only. No migration grants `UPDATE` or `DELETE` on it.
- Indexes on tables with real data use `CREATE INDEX CONCURRENTLY`, which
  needs `op.execute` and an autocommit block — a plain `CREATE INDEX` takes an
  `ACCESS EXCLUSIVE` lock and stalls every write until it finishes.
- Migrations run as a Cloud Run Job *before* traffic shifts to the new
  revision, so they must be backward compatible with the revision still
  serving. Drop a column in the release *after* the one that stops using it.
