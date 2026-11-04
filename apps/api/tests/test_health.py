"""Liveness and readiness.

`/ready` is what a deploy smoke-tests before shifting traffic, so it has to
actually reach the database. It silently did not during SH-011: psycopg3
refuses to run async on Windows' default ProactorEventLoop, every connection
failed at connect, and the endpoint reported "database down" against a
database that was plainly up. The broad `except` made it look like a verdict
rather than a bug.
"""

from __future__ import annotations

from collections.abc import AsyncIterator

from httpx import AsyncClient


class TestLiveness:
    async def test_ok_without_touching_the_database(self, client: AsyncClient) -> None:
        """No database dependency, on purpose.

        If liveness needed Postgres, one database blip would make Cloud Run
        kill and restart every healthy container at once — turning a
        recoverable fault into an outage.
        """
        response = await client.get("/health")
        assert response.status_code == 200
        assert response.json()["data"]["status"] == "ok"


class TestReadiness:
    async def test_reports_the_database_is_reachable(self, client: AsyncClient) -> None:
        response = await client.get("/ready")
        assert response.status_code == 200, (
            f"readiness failed against the test database: {response.text}"
        )
        assert response.json()["data"] == {"status": "ready", "database": "up"}

    async def test_degraded_is_503_not_200(self, app, client: AsyncClient) -> None:
        """A readiness probe that returns 200 while degraded is worse than none.

        Cloud Run would keep routing traffic to an instance that cannot serve.
        """
        from extraschool_api.db import get_session

        class DeadSession:
            async def execute(self, *_args: object, **_kwargs: object) -> None:
                raise OSError("connection reset by peer")

        async def dead() -> AsyncIterator[DeadSession]:
            yield DeadSession()

        app.dependency_overrides[get_session] = dead
        try:
            response = await client.get("/ready")
        finally:
            app.dependency_overrides.clear()

        assert response.status_code == 503
        assert response.json()["data"] == {"status": "degraded", "database": "down"}
