"""Alembic environment.

The database URL comes from DATABASE_URL through the application's own
settings, never from alembic.ini — a URL in that file would be committed and
would be wrong for every environment but one.

Migrations run synchronously even though the application is async. Alembic's
async support exists, but DDL is sequential by nature and the extra machinery
buys nothing; this also means migrations can run as a plain Cloud Run Job
before traffic shifts, with no event loop to manage. psycopg3 serves both
modes through the one `postgresql+psycopg` dialect, so the URL needs no
rewriting.
"""

from __future__ import annotations

import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from sqlalchemy import engine_from_config, pool

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "apps" / "api" / "src"))

from extraschool_api.models import Base  # noqa: E402
from extraschool_api.settings import get_settings  # noqa: E402

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata

# Keep the +psycopg dialect. psycopg3 serves sync and async connections
# through the same dialect, and stripping it makes SQLAlchemy fall back to
# its default driver -- which here hangs on connect rather than failing.
_url = get_settings().sqlalchemy_url
config.set_main_option("sqlalchemy.url", _url)


def _include_object(obj: object, name: str | None, type_: str, reflected: bool, _compare) -> bool:
    """Keep extension-owned objects out of autogenerate.

    pg_trgm and friends install their own operators and indexes. Without this,
    autogenerate proposes dropping them on every run.
    """
    return not (type_ == "table" and name in {"spatial_ref_sys"})


def run_migrations_offline() -> None:
    context.configure(
        url=_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
        compare_server_default=True,
        include_object=_include_object,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            # Without these two, a changed column type or default is silently
            # not detected and the migration comes back empty.
            compare_type=True,
            compare_server_default=True,
            include_object=_include_object,
            # Every migration in one transaction, so a failure halfway leaves
            # the schema where it started. Postgres supports transactional DDL;
            # this is the main reason to be glad of that.
            transaction_per_migration=False,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
