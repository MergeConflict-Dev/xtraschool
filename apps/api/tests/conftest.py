"""Test fixtures.

Settings come from an explicit object rather than the environment, so the
suite behaves the same on a developer's machine as in CI and does not depend
on whether a .env happens to exist.

There is deliberately no event-loop configuration here. Importing
extraschool_api sets the Windows selector policy, and that happens at
collection time -- before pytest-asyncio builds a loop -- so the loop is
already correct. Verified by removing it and watching the suite still pass,
rather than assumed.
"""

from __future__ import annotations

import os
from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from extraschool_api.main import create_app
from extraschool_api.settings import Settings

# 127.0.0.1, not localhost. The container binds 127.0.0.1 only and Windows
# resolves localhost to ::1 first, so a driver without a connect timeout waits
# on IPv6 forever. In pytest that surfaces as the suite stopping mid-run with
# no error and no summary line -- which looks exactly like a pass.
TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql+psycopg://extraschool:extraschool@127.0.0.1:15432/extraschool_test",
)


@pytest.fixture(scope="session")
def settings() -> Settings:
    return Settings(
        environment="local",
        debug=True,
        secret_key="test-key-not-a-real-secret-at-all",
        database_url=TEST_DATABASE_URL,  # type: ignore[arg-type]
        task_queue_backend="inline",
    )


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
