#!/usr/bin/env python3
"""Seed the local database with demo data.

    make seed

Right now this creates nothing. The ORM models and migrations arrive in
SH-011, and seeding rows before the schema exists would mean writing raw SQL
that the first migration immediately invalidates. What it does do is verify
that the database is reachable and migrated, and fail with a clear message
when it is not — so `make seed` is already the right command to reach for,
and gains its data without the workflow changing.

When SH-011 lands, fill in `seed()`:

  * one admin user from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD (Argon2id)
  * one organiser and one examiner, so role gating can be exercised
  * a Spell Bee word list: a few dozen words across both levels and scopes,
    enough to run a real session once EX-008 exists

Seeding must stay idempotent: running it twice changes nothing.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from dev_check import load_env

REQUIRED_TABLES = ("users",)


def main() -> int:
    env = load_env()
    url = env.get("DATABASE_URL", "")
    if not url:
        print("DATABASE_URL is not set. Run: cp .env.example .env", file=sys.stderr)
        return 1

    try:
        import psycopg
    except ImportError:
        print("psycopg is not installed. Run: uv sync", file=sys.stderr)
        return 1

    dsn = url.replace("postgresql+psycopg://", "postgresql://", 1)
    try:
        conn = psycopg.connect(dsn, connect_timeout=5)
    except Exception as exc:
        print(f"Cannot reach the database: {exc}", file=sys.stderr)
        print("Is the stack running? Try: make up", file=sys.stderr)
        return 1

    with conn:
        rows = conn.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY(%s)",
            (list(REQUIRED_TABLES),),
        ).fetchall()
        missing = set(REQUIRED_TABLES) - {row[0] for row in rows}

    if missing:
        absent = ", ".join(sorted(missing))
        print(f"Database reachable, but the schema is not there yet (no {absent}).")
        print("Nothing to seed until SH-011 adds the models and the first migration.")
        return 0

    print("Schema found. seed() is still empty — see the note at the top of this file.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
