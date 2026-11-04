"""Application factory.

A factory, not a module-level `app`, so tests build an instance with their own
settings instead of mutating a global. `app` at the bottom is what uvicorn and
Cloud Run import.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from extraschool_api.api.errors import register_error_handlers
from extraschool_api.api.middleware import RequestContextMiddleware, configure_logging
from extraschool_api.db import dispose_engine, init_engine
from extraschool_api.routers import health
from extraschool_api.settings import Settings, get_settings

# Tags carry into the generated TypeScript client as namespaces, so these are
# API surface, not decoration. Renaming one renames a client method.
OPENAPI_TAGS = [
    {"name": "health", "description": "Liveness and readiness."},
    {"name": "auth", "description": "Sign in, sessions, OTP."},
    {"name": "users", "description": "Users, roles and grants."},
    {"name": "spellbee", "description": "Words, audio, examiner devices, sessions."},
    {"name": "evaluation", "description": "Evaluations, entries, scoring, results."},
]


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    configure_logging(debug=settings.debug)
    init_engine(settings)
    try:
        yield
    finally:
        await dispose_engine()


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    app = FastAPI(
        title="ExtraSchool API",
        version="0.1.0",
        summary="Talent Portal and Spell Bee Examiner backend.",
        openapi_tags=OPENAPI_TAGS,
        lifespan=lifespan,
        # No interactive docs in production. The schema is published to the
        # client generator in CI; it does not need to be on the internet.
        docs_url=None if settings.is_production else "/docs",
        redoc_url=None,
        openapi_url=None if settings.is_production else "/openapi.json",
    )
    app.state.settings = settings

    # Order matters: this is outermost, so the request id exists before any
    # other middleware or handler can want to log one.
    app.add_middleware(RequestContextMiddleware)

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PATCH", "DELETE"],
            allow_headers=["Content-Type", "X-Request-Id"],
            expose_headers=["X-Request-Id"],
        )

    register_error_handlers(app)

    # Health sits at the root, not under /api: Cloud Run and the deploy smoke
    # test should not have to know the API prefix.
    app.include_router(health.router)

    return app


# Deliberately no module-level `app = create_app()`.
#
# Settings validate at construction, so a module-level instance would make
# `import extraschool_api.main` fail wherever the environment is incomplete —
# in CI, in a linter, in a migration that only wanted the models. Failing
# fast is right for a server starting up and wrong for an import.
#
# Serve it with the factory flag instead:
#
#   uvicorn extraschool_api.main:create_app --factory
#
# Tests call create_app(settings) with their own settings object.
