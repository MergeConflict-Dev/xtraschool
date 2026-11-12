#!/usr/bin/env python3
"""Seed the local database with demo data.

    make seed

Right now that means one administrator, from SEED_ADMIN_EMAIL and
SEED_ADMIN_PASSWORD, with an Argon2id hash. That is everything SH-013 can
seed: there are no roles yet (SH-014 adds `role_grants`) and no words
(PT-038), so an organiser, an examiner and a word list all have to wait for
the tables they live in.

Seeding is idempotent -- running it twice changes nothing and says so.

It refuses to run against anything but ENVIRONMENT=local. A seeded account
has a password that is written down in a file, and the one place that is
acceptable is a database on your own machine.
"""

from __future__ import annotations

import asyncio
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps" / "api" / "src"))

from dev_check import load_env
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

# Imported for its side effect and nothing else. The package __init__ installs
# the Windows selector event-loop policy, and psycopg refuses to run async on
# the ProactorEventLoop asyncio would otherwise give us. It has to happen
# before any loop exists, so it cannot wait until inside asyncio.run() -- by
# then the loop is built and every connection fails at connect.
import extraschool_api  # noqa: F401
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.security.permissions import Role

# Bandit flags the name, not the value. This is the placeholder we check
# FOR, copied from .env.example: finding it set means nobody changed it.
PLACEHOLDER_PASSWORD = "change-me-before-you-forget"  # noqa: S105


async def _ensure_admin_grant(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Give the seeded account a global admin grant if it has none (SH-014).

    Global rather than scoped: this is the account that creates the first
    evaluation, and a grant tied to an evaluation that does not exist yet
    would authorise nothing.

    Returns whether it had to add one, so the caller can say so rather than
    reporting "nothing to do" while quietly fixing something.
    """
    existing = await db.execute(
        select(RoleGrant).where(
            RoleGrant.user_id == user_id,
            RoleGrant.role == Role.ADMIN,
            RoleGrant.evaluation_id.is_(None),
        )
    )
    if existing.scalar_one_or_none() is not None:
        return False

    db.add(RoleGrant(user_id=user_id, role=Role.ADMIN, evaluation_id=None))
    return True


async def seed(email: str, password: str, name: str) -> int:
    # Imported here, not at module scope: these pull in the whole application
    # package, and the error message for "dependencies are not installed"
    # should be the one below rather than a traceback at import time.
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from extraschool_api.db import create_engine
    from extraschool_api.repositories import users as users_repo
    from extraschool_api.security.passwords import hash_password
    from extraschool_api.settings import get_settings

    settings = get_settings()
    if settings.environment != "local":
        print(
            f"Refusing to seed ENVIRONMENT={settings.environment}. "
            "A seeded account's password is written down in a file.",
            file=sys.stderr,
        )
        return 1

    engine = create_engine(settings)
    try:
        sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
        async with sessionmaker() as db:
            existing = await users_repo.get_by_email(db, email)
            if existing is not None:
                # Idempotent, but it still checks the grant: an account
                # seeded before SH-014 has no role at all, and since every
                # endpoint now asks for a permission, that is an
                # administrator who can sign in and do nothing.
                granted = await _ensure_admin_grant(db, existing.id)
                await db.commit()
                if granted:
                    print(f"{email} already exists; granted the admin role it was missing.")
                else:
                    print(f"{email} already exists. Nothing to do.")
                return 0

            user = await users_repo.create(
                db,
                email=email,
                name=name,
                password_hash=hash_password(password),
            )
            await db.flush()
            await _ensure_admin_grant(db, user.id)
            await db.commit()
    finally:
        await engine.dispose()

    print(f"Created {email}.")
    if password == PLACEHOLDER_PASSWORD:
        print(
            "\nThat account still has the placeholder password from "
            ".env.example.\nChange SEED_ADMIN_PASSWORD in .env and run "
            "`make reset && make seed` before you forget."
        )
    return 0


def main() -> int:
    env = load_env()
    if not env.get("DATABASE_URL"):
        print("DATABASE_URL is not set. Run: cp .env.example .env", file=sys.stderr)
        return 1

    email = env.get("SEED_ADMIN_EMAIL", "")
    password = env.get("SEED_ADMIN_PASSWORD", "")
    if not email or not password:
        print(
            "SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must both be set in .env.",
            file=sys.stderr,
        )
        return 1

    # Checked with the same validator the login endpoint uses. Without this,
    # a plausible-looking address in a special-use domain -- admin@…​.local was
    # the default here until it was noticed -- seeds an account cleanly and
    # then fails validation at the sign-in screen, which looks like a broken
    # login rather than a bad seed.
    from email_validator import EmailNotValidError, validate_email

    try:
        validate_email(email, check_deliverability=False)
    except EmailNotValidError as exc:
        print(f"SEED_ADMIN_EMAIL is not an address the API will accept: {exc}", file=sys.stderr)
        print("Reserved domains such as .local, .test and .invalid are refused.", file=sys.stderr)
        return 1

    try:
        return asyncio.run(seed(email, password, env.get("SEED_ADMIN_NAME", "Local Admin")))
    except ImportError as exc:
        print(f"The application package is not importable: {exc}", file=sys.stderr)
        print("Run: uv sync", file=sys.stderr)
        return 1
    except Exception as exc:
        print(f"Seeding failed: {exc}", file=sys.stderr)
        print(
            "Is the stack up and migrated? Try: make up && uv run alembic upgrade head",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
