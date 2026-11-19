#!/usr/bin/env python3
"""Create the first administrator of a deployed environment.

    DATABASE_URL=postgresql://... uv run python infra/scripts/first_admin.py \
        --email someone@example.com --name "Their Name"

`make seed` refuses anything but a local database, because the account it
makes has a password written in a file. A deployed environment still needs
one administrator to invite everybody else, and this is that account:

* **No password.** The account is created with none and with
  `must_change_password`, exactly as an invitation from the Users screen
  creates one. The person then opens the portal, chooses "Forgot password",
  and sets their own. Nobody else ever knows it.
* **Once.** It refuses if any active administrator already exists. After the
  first, administrators are made from the Users screen, where it is audited.

DATABASE_URL is read from the process environment, never from .env, so a
local .env cannot point it at the wrong database. Reach Cloud SQL through
the Cloud SQL Auth Proxy -- see "First administrator" in infra/terraform/README.md.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps" / "api" / "src"))

# For its side effect: installs the selector event-loop policy psycopg needs
# on Windows, before any loop exists.
import extraschool_api  # noqa: F401


async def create_first_admin(database_url: str, email: str, name: str) -> int:
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from extraschool_api.models.role_grant import RoleGrant
    from extraschool_api.models.user import User
    from extraschool_api.repositories import users as users_repo
    from extraschool_api.security.permissions import Role

    url = database_url.replace("postgresql://", "postgresql+psycopg://", 1)
    engine = create_async_engine(url)
    try:
        sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
        async with sessionmaker() as db:
            admins = await db.execute(
                select(User.email)
                .join(RoleGrant, RoleGrant.user_id == User.id)
                .where(RoleGrant.role == Role.ADMIN, User.deleted_at.is_(None))
                .limit(1)
            )
            if (existing := admins.scalar_one_or_none()) is not None:
                print(
                    f"Refusing: {existing} is already an administrator here. "
                    "Add further administrators from the Users screen.",
                    file=sys.stderr,
                )
                return 1

            if await users_repo.get_by_email(db, email) is not None:
                print(f"Refusing: {email} already has an account.", file=sys.stderr)
                return 1

            user = await users_repo.create(
                db,
                email=email,
                name=name.strip(),
                password_hash=None,
                must_change_password=True,
            )
            await db.flush()
            db.add(RoleGrant(user_id=user.id, role=Role.ADMIN, evaluation_id=None))
            await db.commit()
    finally:
        await engine.dispose()

    print(
        f"Created {email} as administrator, with no password.\n"
        "Open the portal, choose 'Forgot password', and enter that address "
        "to set one."
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--email", required=True)
    parser.add_argument("--name", required=True)
    args = parser.parse_args()

    database_url = os.environ.get("DATABASE_URL", "")
    if not database_url:
        print("DATABASE_URL is not set in the environment.", file=sys.stderr)
        return 1
    return asyncio.run(create_first_admin(database_url, args.email, args.name))


if __name__ == "__main__":
    sys.exit(main())
