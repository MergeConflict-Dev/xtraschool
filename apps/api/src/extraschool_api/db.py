"""Async engine and session, and the dependency routers use to get one.

One engine per process, created at startup and disposed at shutdown. Cloud Run
can start many instances against a db-f1-micro with few connection slots, so
pools are deliberately small (settings.db_pool_size) and requests queue rather
than exhausting the server.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from extraschool_api.settings import Settings

_engine: AsyncEngine | None = None
_sessionmaker: async_sessionmaker[AsyncSession] | None = None


def create_engine(settings: Settings) -> AsyncEngine:
    return create_async_engine(
        settings.sqlalchemy_url,
        echo=settings.db_echo,
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_timeout=settings.db_pool_timeout,
        # Cloud SQL drops idle connections, and a pooled connection that the
        # server has already closed fails on first use rather than on
        # checkout. pre_ping costs a round trip and saves a 500.
        pool_pre_ping=True,
        pool_recycle=1800,
    )


def init_engine(settings: Settings) -> None:
    global _engine, _sessionmaker
    _engine = create_engine(settings)
    _sessionmaker = async_sessionmaker(
        _engine,
        expire_on_commit=False,  # a returned model stays readable after commit
        autoflush=False,
    )


async def dispose_engine() -> None:
    global _engine, _sessionmaker
    if _engine is not None:
        await _engine.dispose()
    _engine, _sessionmaker = None, None


def get_engine() -> AsyncEngine:
    if _engine is None:
        raise RuntimeError("Engine not initialised. init_engine() runs in the app lifespan.")
    return _engine


async def get_session() -> AsyncIterator[AsyncSession]:
    """One session per request.

    It does not commit. The service owns the transaction boundary, because one
    use case often spans several repositories and only the caller knows where
    the unit of work ends. Rolling back here on an exception means a handler
    that forgot to commit leaves nothing half-written.
    """
    if _sessionmaker is None:
        raise RuntimeError("Engine not initialised. init_engine() runs in the app lifespan.")
    async with _sessionmaker() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


def get_app_settings(request: Request) -> Settings:
    """The settings this app was built with -- not a fresh read of the env.

    Depending on get_settings here looked equivalent and was not. create_app
    takes a Settings object and stores it on app.state; get_settings returns
    an lru_cached read of the environment. Where the two differ, the engine
    was built from one and every endpoint read the other.

    It surfaced as a test writing mail into the repository instead of the
    temporary directory its settings named, which is the harmless version.
    The same split would have had an endpoint reading a stale cookie policy
    or the wrong bucket.
    """
    settings: Settings = request.app.state.settings
    return settings


SessionDep = Annotated[AsyncSession, Depends(get_session)]
SettingsDep = Annotated[Settings, Depends(get_app_settings)]
