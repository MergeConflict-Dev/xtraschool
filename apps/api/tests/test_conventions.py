"""The conventions from DEVELOPMENT.md section 3.1, asserted rather than documented.

These are the rules every later endpoint inherits. A convention nothing checks
is a convention that erodes, one endpoint at a time, and the erosion is only
visible once the generated TypeScript client has two response shapes in it.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from pydantic import BaseModel

from extraschool_api.api.errors import CONTENT_TYPE, ErrorCode, ProblemError, not_found
from extraschool_api.api.middleware import REQUEST_ID_HEADER
from extraschool_api.settings import Settings


class Payload(BaseModel):
    """Module level on purpose.

    This file uses `from __future__ import annotations`, so annotations are
    strings at runtime. FastAPI resolves them with get_type_hints against the
    module namespace, where a class defined inside a test function does not
    exist -- it silently becomes a query parameter instead of a body.
    """

    count: int


class TestEnvelope:
    async def test_success_is_wrapped_in_data_and_meta(self, client: AsyncClient) -> None:
        body = (await client.get("/health")).json()
        assert set(body) == {"data", "meta"}
        assert body["data"]["status"] == "ok"

    async def test_meta_carries_the_request_id(self, client: AsyncClient) -> None:
        body = (await client.get("/health")).json()
        assert body["meta"]["request_id"]


class TestRequestId:
    async def test_generated_when_absent(self, client: AsyncClient) -> None:
        response = await client.get("/health")
        assert response.headers[REQUEST_ID_HEADER]

    async def test_inbound_id_is_honoured(self, client: AsyncClient) -> None:
        """A Cloud Task handler must be traceable to the request that queued it."""
        response = await client.get("/health", headers={REQUEST_ID_HEADER: "abc123"})
        assert response.headers[REQUEST_ID_HEADER] == "abc123"
        assert response.json()["meta"]["request_id"] == "abc123"

    async def test_distinct_per_request(self, client: AsyncClient) -> None:
        first = (await client.get("/health")).headers[REQUEST_ID_HEADER]
        second = (await client.get("/health")).headers[REQUEST_ID_HEADER]
        assert first != second


class TestProblemDetails:
    async def test_unknown_route_is_rfc7807(self, client: AsyncClient) -> None:
        response = await client.get("/nope")
        assert response.status_code == 404
        assert response.headers["content-type"].startswith(CONTENT_TYPE)
        body = response.json()
        assert body["code"] == ErrorCode.NOT_FOUND
        assert {"type", "title", "status", "detail", "code", "instance"} <= set(body)

    async def test_problem_carries_the_request_id(self, client: AsyncClient) -> None:
        body = (await client.get("/nope")).json()
        assert body["request_id"]

    async def test_validation_errors_are_flattened_per_field(
        self, app: FastAPI, client: AsyncClient
    ) -> None:
        @app.post("/_t/validate")
        async def _ep(body: Payload) -> dict[str, int]:  # pragma: no cover - via HTTP
            return {"count": body.count}

        response = await client.post("/_t/validate", json={"count": "not a number"})
        assert response.status_code == 422
        body = response.json()
        assert body["code"] == ErrorCode.VALIDATION_FAILED
        assert body["errors"][0]["field"] == "count"

    async def test_unhandled_exception_leaks_nothing(
        self, app: FastAPI, tolerant_client: AsyncClient
    ) -> None:
        """The detail must never contain the exception text.

        Tracebacks routinely carry SQL, file paths and connection strings.
        """

        @app.get("/_t/boom")
        async def _ep() -> None:  # pragma: no cover - exercised via HTTP
            raise RuntimeError("password=hunter2 in postgresql://user:pw@host/db")

        response = await tolerant_client.get("/_t/boom")
        assert response.status_code == 500
        body = response.json()
        assert "hunter2" not in response.text
        assert "postgresql" not in response.text
        assert body["code"] == ErrorCode.INTERNAL
        assert body["request_id"]

    async def test_service_errors_surface_with_their_code(
        self, app: FastAPI, client: AsyncClient
    ) -> None:
        @app.get("/_t/missing")
        async def _ep() -> None:  # pragma: no cover - exercised via HTTP
            raise not_found("That word")

        response = await client.get("/_t/missing")
        assert response.status_code == 404
        assert response.json()["detail"] == "That word was not found."

    def test_error_codes_are_unique(self) -> None:
        """Reusing a value would silently merge two conditions for every client."""
        values = [c.value for c in ErrorCode]
        assert len(values) == len(set(values))

    def test_problem_error_defaults_are_sane(self) -> None:
        err = ProblemError(409, ErrorCode.CONFLICT, "Already there.")
        assert err.errors is None and err.headers is None


class TestOpenAPI:
    async def test_schema_is_generated(self, client: AsyncClient) -> None:
        schema = (await client.get("/openapi.json")).json()
        assert schema["info"]["title"] == "ExtraSchool API"

    async def test_every_route_is_tagged(self, client: AsyncClient) -> None:
        """Tags become namespaces in the generated TypeScript client.

        An untagged route lands in a `default` namespace, which is where API
        methods go to be lost.
        """
        schema = (await client.get("/openapi.json")).json()
        declared = {t["name"] for t in schema.get("tags", [])}
        for path, methods in schema["paths"].items():
            for method, op in methods.items():
                tags = set(op.get("tags", []))
                assert tags, f"{method.upper()} {path} has no tag"
                assert tags <= declared, f"{method.upper()} {path} uses an undeclared tag"


class TestSettings:
    def test_placeholder_secret_is_refused(self) -> None:
        """dev_check warns about this; here it is fatal, because production
        reaching this line means the placeholder shipped."""
        with pytest.raises(ValueError, match="placeholder"):
            Settings(
                secret_key="change-me-in-production",
                database_url="postgresql://u:p@localhost:5432/db",  # type: ignore[arg-type]
            )

    def test_short_secret_is_refused(self) -> None:
        with pytest.raises(ValueError):
            Settings(
                secret_key="tooshort",
                database_url="postgresql://u:p@localhost:5432/db",  # type: ignore[arg-type]
            )

    def test_driver_is_added_to_the_url(self) -> None:
        s = Settings(
            secret_key="a-perfectly-adequate-secret",
            database_url="postgresql://u:p@localhost:5432/db",  # type: ignore[arg-type]
        )
        assert s.sqlalchemy_url.startswith("postgresql+psycopg://")

    def test_driver_is_not_added_twice(self) -> None:
        s = Settings(
            secret_key="a-perfectly-adequate-secret",
            database_url="postgresql+psycopg://u:p@localhost:5432/db",  # type: ignore[arg-type]
        )
        assert s.sqlalchemy_url.count("+psycopg") == 1


class TestProductionHardening:
    def test_docs_are_closed_in_production(self) -> None:
        from extraschool_api.main import create_app

        prod = create_app(
            Settings(
                environment="production",
                secret_key="a-perfectly-adequate-secret",
                database_url="postgresql://u:p@localhost:5432/db",  # type: ignore[arg-type]
            )
        )
        assert prod.docs_url is None
        assert prod.openapi_url is None
