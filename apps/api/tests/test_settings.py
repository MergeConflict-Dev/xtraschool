"""How a deployed container finds its database.

The interesting case is Cloud Run, where there is no host and no port: the
instance arrives as a Unix socket that Cloud Run mounts into the container.
Getting that URL wrong is the kind of mistake that passes every local test and
then fails on the first deploy, so the assertions here go all the way down to
the keyword arguments psycopg will receive.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError
from sqlalchemy.dialects.postgresql import psycopg
from sqlalchemy.engine import make_url

from extraschool_api.settings import Settings

CONNECTION_NAME = "xtraschool-513706:asia-south1:es-staging-pg"

# _env_file=None for the same reason infra/scripts/dump_openapi.py uses it:
# otherwise whatever .env the developer happens to have supplies DATABASE_URL,
# every assertion here passes for the wrong reason, and the Cloud Run path --
# the only one these tests exist to cover -- is never exercised at all.
BASE = {"_env_file": None, "secret_key": "a-secret-long-enough-to-pass"}

CLOUD_RUN_ENV = {
    **BASE,
    "db_connection_name": CONNECTION_NAME,
    "db_password": "s3cret",
}


@pytest.fixture(autouse=True)
def _no_inherited_database_url(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep a real DATABASE_URL out of every test in this file.

    `_env_file=None` above stops a developer's .env supplying one, but it
    does nothing about the process environment, and CI sets DATABASE_URL
    as a job-level variable so the suite has a database to talk to. That
    variable outranks the Cloud SQL parts these tests exist to exercise,
    so four of them asserted against the test database instead and CI had
    been red on main since the workflow started setting it.

    Autouse rather than a fixture each test asks for: the whole file is
    about assembling a URL from nothing, and a test added later would
    inherit the same trap without anyone noticing.
    """
    monkeypatch.delenv("DATABASE_URL", raising=False)


def test_cloud_sql_parts_assemble_a_url() -> None:
    settings = Settings(**CLOUD_RUN_ENV)  # type: ignore[arg-type]

    assert settings.database_url is not None
    assert f"host=/cloudsql/{CONNECTION_NAME}" in str(settings.database_url)


def test_the_socket_path_reaches_psycopg_as_a_socket() -> None:
    """The assertion that would have caught the percent-encoded form.

    That spelling validates and reads correctly, and then libpq tries to
    resolve a hostname made of escapes. What matters is not how the URL looks
    but what the driver is finally handed, which is this.
    """
    settings = Settings(**CLOUD_RUN_ENV)  # type: ignore[arg-type]

    _, kwargs = psycopg.dialect().create_connect_args(make_url(settings.sqlalchemy_url))

    assert kwargs["host"] == f"/cloudsql/{CONNECTION_NAME}"
    assert kwargs["dbname"] == "extraschool"
    assert kwargs["user"] == "extraschool"
    assert kwargs["password"] == "s3cret"
    # localhost occupies the host position only to satisfy PostgresDsn; if it
    # survived this far the container would talk to itself.
    assert "localhost" not in str(kwargs.get("host"))


def test_a_password_with_url_characters_survives() -> None:
    settings = Settings(**{**CLOUD_RUN_ENV, "db_password": "p@ss/w0rd"})  # type: ignore[arg-type]

    _, kwargs = psycopg.dialect().create_connect_args(make_url(settings.sqlalchemy_url))

    assert kwargs["password"] == "p@ss/w0rd"
    assert kwargs["host"] == f"/cloudsql/{CONNECTION_NAME}"


def test_an_explicit_url_is_left_alone() -> None:
    direct = "postgresql://u:p@127.0.0.1:15432/extraschool"
    settings = Settings(**BASE, database_url=direct)  # type: ignore[arg-type]

    assert settings.sqlalchemy_url.startswith("postgresql+psycopg://")
    assert "cloudsql" not in settings.sqlalchemy_url


def test_neither_is_refused_at_startup() -> None:
    """A deploy is the right place to find this out, not a live session."""
    with pytest.raises(ValidationError, match="No database configured"):
        Settings(**BASE)  # type: ignore[call-arg]
