"""SH-007. The headers every answer carries.

These are cheap to add and silent when they go missing, which is the whole
reason they are tested: nothing fails, nothing logs, and the gap is found by
whoever runs the security review three sprints later.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient

from extraschool_api.api.security_headers import API_CSP, HSTS, STATIC_HEADERS
from extraschool_api.main import create_app
from extraschool_api.settings import Settings


async def _get(app: FastAPI, path: str) -> dict[str, str]:
    """Headers for one request, with no lifespan and so no database.

    Everything asked for here answers from the app itself: /health takes no
    session, an unauthenticated request is refused before a handler runs, and
    a 404 never reaches one at all.
    """
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get(path)
    return dict(response.headers)


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/health", "/api/words", "/no-such-path"])
async def test_every_answer_carries_them(app: FastAPI, path: str) -> None:
    """A 200, a 401 and a 404 are all answers somebody's browser receives."""
    headers = await _get(app, path)

    for key, value in STATIC_HEADERS.items():
        assert headers[key.lower()] == value
    assert headers["content-security-policy"] == API_CSP
    assert headers["cache-control"] == "no-store"


@pytest.mark.asyncio
async def test_a_failure_carries_them_too(settings: Settings) -> None:
    """The 500 for an unhandled exception is written *above* the middleware.

    Starlette's ServerErrorMiddleware wraps everything the application adds,
    so the response it produces never passes through SecurityHeadersMiddleware
    at all. problem_response merges them in instead. Found by this test
    failing, which is the only reason it is phrased this precisely.
    """
    application = create_app(settings)

    @application.get("/boom")
    async def boom() -> None:
        raise RuntimeError("a handler that fails")

    headers = await _get(application, "/boom")
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["content-security-policy"] == API_CSP


@pytest.mark.asyncio
async def test_local_does_not_claim_tls(app: FastAPI) -> None:
    """HSTS from http://localhost pins that origin to https for a year.

    Not a theoretical nuisance: it is browser-wide and per-origin, so it
    breaks every other project the developer runs on that port too, and the
    only cure is clearing the browser's HSTS store by hand.
    """
    assert "strict-transport-security" not in await _get(app, "/health")


@pytest.mark.asyncio
async def test_a_deployed_environment_does(settings: Settings) -> None:
    staging = create_app(settings.model_copy(update={"environment": "staging"}))
    assert (await _get(staging, "/health"))["strict-transport-security"] == HSTS


@pytest.mark.asyncio
async def test_the_docs_are_exempt_from_the_policy(app: FastAPI) -> None:
    """Swagger UI loads its script from a CDN, which `default-src 'none'`
    would leave as a blank page. The docs are off in production, so the
    exemption covers local and staging -- and it is one path, not a prefix."""
    assert "content-security-policy" not in await _get(app, "/docs")
    assert (await _get(app, "/openapi.json"))["content-security-policy"] == API_CSP


@pytest.mark.asyncio
async def test_a_handler_that_sets_its_own_keeps_it(settings: Settings) -> None:
    """setdefault, not assignment: an endpoint that means something else --
    a cacheable public asset, say -- must be able to say so."""
    application = create_app(settings)

    @application.get("/cacheable")
    async def cacheable() -> JSONResponse:
        return JSONResponse({"ok": True}, headers={"Cache-Control": "public, max-age=60"})

    assert (await _get(application, "/cacheable"))["cache-control"] == "public, max-age=60"
