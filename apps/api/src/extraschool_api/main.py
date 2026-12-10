"""Application factory.

A factory, not a module-level `app`, so tests build an instance with their own
settings instead of mutating a global. `app` at the bottom is what uvicorn and
Cloud Run import.
"""

from __future__ import annotations

import asyncio
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.routing import APIRoute

from extraschool_api.api import error_reporting
from extraschool_api.api.errors import register_error_handlers
from extraschool_api.api.middleware import RequestContextMiddleware, configure_logging
from extraschool_api.api.security_headers import SecurityHeadersMiddleware
from extraschool_api.db import dispose_engine, init_engine
from extraschool_api.routers import (
    audit,
    auth,
    batches,
    dashboard,
    entries,
    evaluate,
    evaluations,
    exam_sessions,
    examiner_auth,
    examiner_sync,
    folders,
    health,
    human_check,
    labels,
    reconcile,
    report,
    results,
    rubrics,
    search,
    students,
    tasks,
    users,
    words,
)
from extraschool_api.routers import (
    settings as app_settings,
)

# Imported for the side effect of registering their @task handlers. A
# handler that nothing imports is a 404 from the queue, which Cloud Tasks
# reads as permanent -- the mail would simply never be sent and nothing
# would say so.
#
# word_audio joined on 2026-11-23, after exactly that: adding a word in
# the portal queued `generate_word_audio`, the name was not registered
# because nothing imported the module, and the word was saved with no
# recording and no error anywhere.
from extraschool_api.services import mail_queue as _mail_queue  # noqa: F401
from extraschool_api.services import word_audio as _word_audio  # noqa: F401
from extraschool_api.settings import Settings, get_settings

# Tags carry into the generated TypeScript client as namespaces, so these are
# API surface, not decoration. Renaming one renames a client method.
OPENAPI_TAGS = [
    {"name": "health", "description": "Liveness and readiness."},
    {"name": "auth", "description": "Sign in, sessions, OTP."},
    {"name": "users", "description": "Users, roles and grants."},
    # Its own namespace rather than part of spellbee: the one setting here
    # today is a Spell Bee one, but the table and the permission are the
    # platform's, and the second setting will not be about words.
    {"name": "settings", "description": "Decisions made in the portal for everybody."},
    {"name": "spellbee", "description": "Words, audio, examiner devices, sessions."},
    {"name": "evaluation", "description": "Evaluations, entries, scoring, results."},
    {"name": "search", "description": "One box across contests, students and words."},
]


def operation_id(route: APIRoute) -> str:
    """Name an operation after its handler, so the client reads like one.

    FastAPI's default folds the path and the verb into the id, which the
    TypeScript generator then turns into method names like
    `AuthService.loginApiAuthLoginPost()`. The handler name alone gives
    `AuthService.login()` and `SpellbeeService.listWords()`.

    This makes every handler name API surface, the way the tags above already
    are: renaming `list_words` renames a client method. The ids have to stay
    unique across the whole app for that, which `dump_openapi.py` checks on
    every generation rather than leaving to FastAPI's warning.
    """
    return route.name


def _refuse_an_incompatible_event_loop() -> None:
    """Fail at startup rather than on every request that touches Postgres.

    psycopg cannot run async on Windows' ProactorEventLoop. The selector
    policy this package's __init__ installs covers pytest, Alembic and
    `python -m`, but it cannot cover uvicorn: uvicorn 0.54 chooses the loop
    with an explicit factory (uvicorn/loops/asyncio.py), which on Windows is
    ProactorEventLoop unless it is running with a subprocess -- and --reload
    and --workers are both subprocess modes. It also builds that loop before
    importing the application, so there is no import side effect that could
    get there first.

    Without this the server starts, reports healthy, and returns 500 from
    everything that reads the database. Linux is unaffected, so this never
    runs on Cloud Run.
    """
    if sys.platform != "win32":  # pragma: no cover - CI is Linux
        return
    proactor = getattr(asyncio, "ProactorEventLoop", None)
    if proactor is not None and isinstance(asyncio.get_running_loop(), proactor):
        raise RuntimeError(
            "This is a ProactorEventLoop, and psycopg cannot run async on one, "
            "so every database call would fail.\n"
            "Start the API with `make api`, or add --reload to the uvicorn "
            "command: uvicorn switches to a selector loop for subprocess modes."
        )


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    configure_logging(debug=settings.debug)
    error_reporting.start(settings)
    _refuse_an_incompatible_event_loop()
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
        generate_unique_id_function=operation_id,
        lifespan=lifespan,
        # No interactive docs in production. The schema is published to the
        # client generator in CI; it does not need to be on the internet.
        docs_url=None if settings.is_production else "/docs",
        redoc_url=None,
        openapi_url=None if settings.is_production else "/openapi.json",
    )
    app.state.settings = settings

    # Order matters, and reads backwards: Starlette's add_middleware inserts
    # each one at the front of the stack, so the last registered is the
    # outermost. Registering this first puts it closest to the handlers,
    # which is what it is for -- the request id exists before any handler or
    # dependency can want to log one.
    app.add_middleware(RequestContextMiddleware)

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PATCH", "DELETE"],
            # X-CSRF-Token or every unsafe request fails preflight. CORS only
            # applies to the split-origin dev setup -- in staging and
            # production Firebase Hosting rewrites /api to Cloud Run, so the
            # portal and the API are one origin and none of this runs.
            allow_headers=["Content-Type", "X-Request-Id", "X-CSRF-Token"],
            expose_headers=["X-Request-Id"],
        )

    # Last, and therefore outermost of the three: a CORS preflight and a 404
    # are responses too, and they are the ones a reader would forget to cover
    # by hand. The 500 for an unhandled exception is written further out than
    # any middleware; errors.py covers that one.
    app.add_middleware(
        SecurityHeadersMiddleware,
        # Local has no TLS, and HSTS on http://localhost would pin that
        # origin to https in the developer's browser for a year.
        hsts=settings.environment != "local",
        csp_exempt=(app.docs_url,) if app.docs_url else (),
    )

    register_error_handlers(app)

    # Health sits at the root, not under /api: Cloud Run and the deploy smoke
    # test should not have to know the API prefix.
    app.include_router(health.router)
    app.include_router(auth.router, prefix=settings.api_prefix)
    app.include_router(examiner_auth.router, prefix=settings.api_prefix)
    app.include_router(examiner_sync.router, prefix=settings.api_prefix)
    app.include_router(evaluations.router, prefix=settings.api_prefix)
    app.include_router(exam_sessions.router, prefix=settings.api_prefix)
    app.include_router(folders.router, prefix=settings.api_prefix)
    app.include_router(students.router, prefix=settings.api_prefix)
    app.include_router(labels.router, prefix=settings.api_prefix)
    app.include_router(batches.router, prefix=settings.api_prefix)
    app.include_router(entries.router, prefix=settings.api_prefix)
    app.include_router(reconcile.router, prefix=settings.api_prefix)
    app.include_router(rubrics.router, prefix=settings.api_prefix)
    app.include_router(evaluate.router, prefix=settings.api_prefix)
    app.include_router(human_check.router, prefix=settings.api_prefix)
    app.include_router(results.router, prefix=settings.api_prefix)
    app.include_router(report.router, prefix=settings.api_prefix)
    app.include_router(audit.router, prefix=settings.api_prefix)
    app.include_router(search.router, prefix=settings.api_prefix)
    app.include_router(audit.platform_router, prefix=settings.api_prefix)
    app.include_router(dashboard.router, prefix=settings.api_prefix)
    app.include_router(users.router, prefix=settings.api_prefix)
    app.include_router(words.router, prefix=settings.api_prefix)
    app.include_router(app_settings.router, prefix=settings.api_prefix)
    # The desktop app's bearer-authenticated read of the same value.
    app.include_router(app_settings.examiner_router, prefix=settings.api_prefix)
    # Not in the OpenAPI schema: Cloud Tasks calls this, never a browser.
    app.include_router(tasks.router, prefix=settings.api_prefix)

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
