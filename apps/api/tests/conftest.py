"""Test fixtures.

Settings come from an explicit object rather than the environment, so the
suite behaves the same on a developer's machine as in CI and does not depend
on whether a .env happens to exist.

There is deliberately no event-loop configuration here. Importing
extraschool_api sets the Windows selector policy, and that happens at
collection time -- before pytest-asyncio builds a loop -- so the loop is
already correct. Verified by removing it and watching the suite still pass,
rather than assumed.

The schema is built with create_all rather than by running Alembic. That is
safe only because `alembic check` runs in CI and fails when the models and
the migrations disagree -- it is the check, not this file, that guarantees
the tables here match the ones production gets. Running Alembic instead would
mean pointing its env.py at a different database from the one in .env, which
is one typo away from migrating the development database from a test run.
"""

from __future__ import annotations

import os
from collections.abc import AsyncIterator, Callable, Iterator
from email.parser import BytesParser
from email.policy import default
from pathlib import Path

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.main import create_app
from extraschool_api.models import Base
from extraschool_api.models.user import User
from extraschool_api.security.passwords import hash_password
from extraschool_api.settings import Settings

# 127.0.0.1, not localhost. The container binds 127.0.0.1 only and Windows
# resolves localhost to ::1 first, so a driver without a connect timeout waits
# on IPv6 forever. In pytest that surfaces as the suite stopping mid-run with
# no error and no summary line -- which looks exactly like a pass.
TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql+psycopg://extraschool:extraschool@127.0.0.1:15432/extraschool_test",
)

#: Long enough to satisfy min_password_length, and a reminder of why the
#: policy is a length floor and not a character-class rule.
PASSWORD = "correct horse battery staple"

# Everything SH-013 writes. TRUNCATE ... CASCADE between tests is faster than
# a transactional rollback here and survives the service committing, which it
# does -- a failed login has to commit its attempt row before raising.
_TABLES = (
    "users, sessions, password_reset_tokens, login_attempts, words, task_runs, "
    "email_log, email_suppressions"
)


@pytest.fixture(scope="session")
def settings(tmp_path_factory: pytest.TempPathFactory) -> Settings:
    return Settings(
        environment="local",
        debug=True,
        secret_key="test-key-not-a-real-secret-at-all",
        database_url=TEST_DATABASE_URL,  # type: ignore[arg-type]
        task_queue_backend="inline",
        # Out of the repository. Mail written into the working tree is mail
        # that eventually gets committed.
        mail_sink_dir=str(tmp_path_factory.mktemp("mail-sink")),
    )


@pytest.fixture(scope="session")
def sync_engine() -> Iterator[Engine]:
    """A plain synchronous engine for fixtures to set up and tear down with.

    Synchronous on purpose: a session-scoped async fixture would need a
    session-scoped event loop, and the suite runs function-scoped loops.
    Setup does not need to be async to be correct.
    """
    engine = create_engine(TEST_DATABASE_URL, future=True)
    yield engine
    engine.dispose()


@pytest.fixture(scope="session", autouse=True)
def database_schema(sync_engine: Engine) -> None:
    with sync_engine.begin() as conn:
        # Mirrors the baseline migration. Nothing in SH-013 needs these; a
        # table added later with a trigram index would fail without them, and
        # the failure would look like a model bug rather than a fixture gap.
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS btree_gin"))
        # Dropped first so a schema left behind by an older revision does not
        # quietly satisfy create_all and then fail on a column that moved.
        Base.metadata.drop_all(conn)
        Base.metadata.create_all(conn)


@pytest.fixture(autouse=True)
def clean_database(database_schema: None, sync_engine: Engine) -> None:
    with sync_engine.begin() as conn:
        conn.execute(text(f"TRUNCATE {_TABLES} RESTART IDENTITY CASCADE"))


@pytest.fixture(autouse=True)
def clean_mail_sink(settings: Settings) -> None:
    """The sink directory is session-scoped; its contents must not be.

    Without this, "exactly one email was sent" passes on the first test that
    asserts it and fails on the second, for reasons that have nothing to do
    with either.
    """
    directory = Path(settings.mail_sink_dir)
    for path in directory.glob("*.eml"):
        path.unlink()


@pytest.fixture
def make_user(sync_engine: Engine) -> Callable[..., User]:
    """Create a user directly, bypassing the API.

    There is no endpoint that creates users yet -- PT-001 builds it -- and a
    test should not be blocked on a task three sprints away.
    """

    def _make(
        email: str = "organiser@extraschool.example",
        password: str | None = PASSWORD,
        *,
        name: str = "Test Organiser",
        is_active: bool = True,
        must_change_password: bool = False,
    ) -> User:
        with SyncSession(sync_engine) as db:
            user = User(
                email=email.lower(),
                name=name,
                password_hash=hash_password(password) if password is not None else None,
                is_active=is_active,
                must_change_password=must_change_password,
            )
            db.add(user)
            db.commit()
            db.refresh(user)
            db.expunge(user)
            return user

    return _make


@pytest_asyncio.fixture
async def app(settings: Settings) -> AsyncIterator[FastAPI]:
    application = create_app(settings)
    # Entering the lifespan here, rather than letting the transport do it,
    # means the engine is initialised and disposed per test — no connection
    # outlives the test that opened it.
    async with application.router.lifespan_context(application):
        yield application


@pytest_asyncio.fixture
async def client(app: FastAPI) -> AsyncIterator[AsyncClient]:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


@pytest_asyncio.fixture
async def tolerant_client(app: FastAPI) -> AsyncIterator[AsyncClient]:
    """A client that returns the 500 instead of re-raising.

    ASGITransport defaults to raise_app_exceptions=True, which is right for
    most tests -- an unexpected error should fail loudly. But it makes the
    500 handler itself untestable, and that handler is the one guaranteeing
    we never leak a traceback to a user.
    """
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


@pytest_asyncio.fixture
async def signed_in(client: AsyncClient, make_user: Callable[..., User]) -> User:
    """A signed-in client. The CSRF header is set for the rest of the test.

    httpx keeps the Set-Cookie values in its own jar, so `client` behaves like
    a browser from here on -- which is exactly the thing being tested.
    """
    user = make_user()
    response = await client.post(
        "/api/auth/login", json={"email": user.email, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    client.headers["X-CSRF-Token"] = response.json()["data"]["csrf_token"]
    return user


@pytest.fixture
def sink_dir(settings: Settings) -> Path:
    return Path(settings.mail_sink_dir)


@pytest.fixture
def sent_emails(sink_dir: Path) -> Callable[[], list[str]]:
    """The plain-text body of each message in the sink, oldest first.

    Parsed rather than read as text, because an .eml longer than 78 columns
    is quoted-printable encoded and a reset URL is long enough to be split
    across lines by a soft break. Reading the raw file would find a token
    with an `=\\n` in the middle of it and report a mismatch that is really
    an encoding the parser exists to undo.
    """

    def _read() -> list[str]:
        bodies: list[str] = []
        for path in sorted(sink_dir.glob("*.eml")):
            # Closed explicitly: filterwarnings=error turns the ResourceWarning
            # from a leaked handle into a test failure, in a different test
            # from the one that leaked it.
            with path.open("rb") as handle:
                message = BytesParser(policy=default).parse(handle)
            body = message.get_body(preferencelist=("plain",))
            assert body is not None, f"{path} has no text/plain part"
            bodies.append(str(body.get_content()))
        return bodies

    return _read
